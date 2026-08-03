/**
 * 工作站操作：打开任意方块/实体窗口，并封装可可靠自动化的专用工作站 API。
 *
 * 通用工作站（工作台、切石机、织布机、锻造台、制图台、砂轮、酿造台、
 * 信标等）使用 open + status，再由 item_transfer 精确操作窗口槽位。熔炉、
 * 附魔台、铁砧和村民交易使用本工具的专用 action。
 */

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { parseCoords } from '../utils.js';

interface ItemLike {
  slot: number;
  type: number;
  metadata: number;
  count: number;
  name?: string;
  displayName?: string;
}

interface WindowLike {
  title?: string;
  type?: string | number;
  slots: Array<ItemLike | null>;
  inventoryStart: number;
  inventoryEnd: number;
  close?: () => void;
  fuel?: number | null;
  progress?: number | null;
  inputItem?: () => ItemLike | null;
  fuelItem?: () => ItemLike | null;
  outputItem?: () => ItemLike | null;
  putInput?: (type: number, metadata: number, count: number) => Promise<void>;
  putFuel?: (type: number, metadata: number, count: number) => Promise<void>;
  takeInput?: () => Promise<ItemLike>;
  takeFuel?: () => Promise<ItemLike>;
  takeOutput?: () => Promise<ItemLike>;
  enchantments?: Array<{ level: number; expected?: { enchant?: number; level?: number } }>;
  putTargetItem?: (item: ItemLike) => Promise<ItemLike | void>;
  putLapis?: (item: ItemLike) => Promise<ItemLike | void>;
  takeTargetItem?: () => Promise<ItemLike>;
  enchant?: (choice: number) => Promise<ItemLike>;
  rename?: (item: ItemLike, name?: string) => Promise<void>;
  combine?: (first: ItemLike, second: ItemLike, name?: string) => Promise<void>;
  trades?: TradeLike[] | null;
}

interface TradeLike {
  inputItem1?: ItemLike;
  inputItem2?: ItemLike;
  outputItem?: ItemLike;
  realPrice?: number;
  hasItem2?: boolean;
  tradeDisabled?: boolean;
  nbTradeUses?: number;
  maximumNbTradeUses?: number;
}

export const workstationActionHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('workstation_action: bot 未连接');
  const b = (bot as unknown as { bot: Bot | null }).bot;
  if (!b) throw new Error('workstation_action: bot 实例不存在');

  const action = String(args?.action ?? 'status').trim().toLowerCase();
  if (action === 'open') return openWorkstation(b, args);

  const window = b.currentWindow as unknown as WindowLike | null;
  if (!window) throw new Error('workstation_action: 当前没有打开的工作站窗口，请先 open');

  if (action === 'status') return { action, window: describeWindow(window) };
  if (action === 'close') {
    b.closeWindow(b.currentWindow!);
    return { action, closed: true };
  }

  if (action === 'furnace_put_input' || action === 'furnace_put_fuel') {
    const item = findInventoryItem(window, args);
    const count = clampCount(args?.count, item.count);
    const method = action === 'furnace_put_input' ? window.putInput : window.putFuel;
    if (!method) throw new Error(`workstation_action: 当前窗口不支持 ${action}`);
    await method(item.type, item.metadata, count);
    return { action, item: describeItem(item), count, window: describeWindow(window) };
  }

  if (action === 'furnace_take_input' || action === 'furnace_take_fuel' || action === 'furnace_take_output') {
    const method = action === 'furnace_take_input'
      ? window.takeInput
      : action === 'furnace_take_fuel' ? window.takeFuel : window.takeOutput;
    if (!method) throw new Error(`workstation_action: 当前窗口不支持 ${action}`);
    const item = await method();
    return { action, item: describeItem(item), window: describeWindow(window) };
  }

  if (action === 'enchant_put_item' || action === 'enchant_put_lapis') {
    const item = findInventoryItem(window, args);
    const method = action === 'enchant_put_item' ? window.putTargetItem : window.putLapis;
    if (!method) throw new Error(`workstation_action: 当前窗口不支持 ${action}`);
    await method(item);
    return { action, item: describeItem(item), window: describeWindow(window) };
  }
  if (action === 'enchant_options') {
    if (!window.enchantments) throw new Error('workstation_action: 当前窗口不是附魔台');
    return { action, options: window.enchantments, window: describeWindow(window) };
  }
  if (action === 'enchant') {
    if (!window.enchant) throw new Error('workstation_action: 当前窗口不是附魔台');
    const choice = clampInteger(args?.choice, 0, 0, 2);
    const item = await window.enchant(choice);
    return { action, choice, item: describeItem(item), window: describeWindow(window) };
  }
  if (action === 'enchant_take') {
    if (!window.takeTargetItem) throw new Error('workstation_action: 当前窗口不是附魔台');
    const item = await window.takeTargetItem();
    return { action, item: describeItem(item), window: describeWindow(window) };
  }

  if (action === 'anvil_rename') {
    if (!window.rename) throw new Error('workstation_action: 当前窗口不是铁砧');
    const item = findInventoryItem(window, args);
    const name = String(args?.name ?? '');
    if (!name) throw new Error('workstation_action: anvil_rename 需要非空 name');
    await window.rename(item, name);
    return { action, item: describeItem(item), name, window: describeWindow(window) };
  }
  if (action === 'anvil_combine') {
    if (!window.combine) throw new Error('workstation_action: 当前窗口不是铁砧');
    const first = findInventoryItem(window, args, 'item_slot', 'item');
    const second = findInventoryItem(window, args, 'second_slot', 'second_item');
    const nameRaw = args?.name;
    const name = nameRaw === undefined || nameRaw === null ? undefined : String(nameRaw);
    await window.combine(first, second, name);
    return {
      action,
      first: describeItem(first),
      second: describeItem(second),
      name,
      window: describeWindow(window),
    };
  }

  if (action === 'trades') {
    if (!window.trades) throw new Error('workstation_action: 当前窗口没有村民报价');
    return { action, trades: window.trades.map(describeTrade), window: describeWindow(window) };
  }
  if (action === 'trade') {
    if (!window.trades) throw new Error('workstation_action: 当前窗口不是村民交易窗口');
    const index = clampInteger(args?.index, -1, 0, window.trades.length - 1);
    if (index < 0) throw new Error('workstation_action: trade 需要有效 index');
    const count = clampInteger(args?.count, 1, 1, 64);
    await b.trade(window as never, index, count);
    return { action, index, count, trade: describeTrade(window.trades[index]), window: describeWindow(window) };
  }

  throw new Error(`workstation_action: 未知 action '${action}'`);
};

async function openWorkstation(b: Bot, args: Record<string, unknown>): Promise<unknown> {
  const entityId = toInteger(args?.entity_id ?? args?.id);
  let window: unknown;
  if (entityId !== null) {
    const entity = b.entities[entityId];
    if (!entity) throw new Error(`workstation_action: 实体 id=${entityId} 不存在`);
    if (entity.name === 'villager') {
      window = await b.openVillager(entity);
    } else {
      const openEntity = b.openEntity as unknown as (target: typeof entity) => Promise<unknown>;
      window = await openEntity(entity);
    }
    return { action: 'open', entity_id: entityId, window: describeWindow(window as WindowLike) };
  }

  const pos = parseCoords(args, 'x', 'y', 'z');
  if (!pos) throw new Error('workstation_action: open 需要 x/y/z 或 entity_id');
  const block = b.blockAt(new Vec3(pos.x, pos.y, pos.z), false);
  if (!block || block.name === 'air') {
    throw new Error(`workstation_action: 坐标 (${pos.x},${pos.y},${pos.z}) 没有方块`);
  }
  if (block.name.includes('furnace') || block.name === 'smoker') {
    window = await b.openFurnace(block);
  } else if (block.name === 'enchanting_table') {
    window = await b.openEnchantmentTable(block);
  } else if (block.name.includes('anvil')) {
    window = await b.openAnvil(block);
  } else {
    window = await b.openBlock(block);
  }
  return {
    action: 'open',
    block: block.name,
    position: pos,
    window: describeWindow(window as WindowLike),
  };
}

function findInventoryItem(
  window: WindowLike,
  args: Record<string, unknown>,
  slotKey = 'item_slot',
  itemKey = 'item',
): ItemLike {
  const slot = toInteger(args[slotKey]);
  if (slot !== null) {
    if (slot < window.inventoryStart || slot >= window.inventoryEnd) {
      throw new Error(`workstation_action: ${slotKey} 应为玩家背包槽位 ${window.inventoryStart}-${window.inventoryEnd - 1}`);
    }
    const item = window.slots[slot];
    if (!item) throw new Error(`workstation_action: 槽位 ${slot} 没有物品`);
    return item;
  }
  const name = String(args[itemKey] ?? '').trim().toLowerCase().replace(/^minecraft:/, '');
  if (!name) throw new Error(`workstation_action: 需要 ${slotKey} 或 ${itemKey}`);
  const item = window.slots.slice(window.inventoryStart, window.inventoryEnd)
    .find(candidate => candidate?.name?.toLowerCase().replace(/^minecraft:/, '') === name);
  if (!item) throw new Error(`workstation_action: 玩家背包中没有 ${name}`);
  return item;
}

function describeWindow(window: WindowLike): Record<string, unknown> {
  return {
    title: window.title ?? '',
    type: window.type ?? '',
    inventory_start: window.inventoryStart,
    inventory_end: window.inventoryEnd,
    fuel: window.fuel ?? undefined,
    progress: window.progress ?? undefined,
    enchantments: window.enchantments ?? undefined,
    trades: window.trades?.map(describeTrade),
    slots: window.slots.flatMap((item, slot) => item ? [{ slot, ...describeItem(item) }] : []),
  };
}

function describeTrade(trade: TradeLike): Record<string, unknown> {
  return {
    input_1: trade.inputItem1 ? describeItem(trade.inputItem1) : null,
    input_2: trade.hasItem2 && trade.inputItem2 ? describeItem(trade.inputItem2) : null,
    output: trade.outputItem ? describeItem(trade.outputItem) : null,
    real_price: trade.realPrice,
    disabled: trade.tradeDisabled ?? false,
    uses: trade.nbTradeUses ?? 0,
    max_uses: trade.maximumNbTradeUses ?? 0,
  };
}

function describeItem(item: ItemLike): Record<string, unknown> {
  return {
    name: item.name ?? '',
    display_name: item.displayName ?? '',
    type: item.type,
    metadata: item.metadata,
    count: item.count,
    slot: item.slot,
  };
}

function toInteger(raw: unknown): number | null {
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(value) ? value : null;
}

function clampCount(raw: unknown, available: number): number {
  return clampInteger(raw, available, 1, available);
}

function clampInteger(raw: unknown, fallback: number, min: number, max: number): number {
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}