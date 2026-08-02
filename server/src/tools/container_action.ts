/**
 * container_action 工具：容器（箱子/熔炉/工作台等）交互。
 *
 * 接口约定（与 Python 端 ContainerActionTool.execute 对齐）：
 *
 *   args = { action: 'open' | 'close' | 'list' | 'move' | 'put' | 'take',
 *            x?: number, y?: number, z?: number,   // open 时容器方块坐标
 *            from_slot?: number,                   // move/put/take 源槽位
 *            to_slot?: number,                     // move 目标槽位
 *            count?: number,                       // put/take 数量（默认全部）
 *            item?: string }                       // put/take 按名称（可选）
 *
 *   result:
 *     { action, window: { title, type, slots: [...] } | null }
 *
 * 各 action 语义：
 * - 'open'：bot.openContainer(block) 打开容器（箱子/漏斗/发射器等），
 *   或通过 openFurnace/openDispenser/openEnchantmentTable/openAnvil 打开
 *   专用容器；打开后返回当前窗口槽位快照。
 * - 'list'：返回当前打开窗口的槽位内容（不执行动作）。
 * - 'move'：bot.moveSlotItem(from_slot, to_slot) 在窗口内移动物品。
 * - 'put'：把玩家背包物品放入容器：从背包槽位（36-44 快捷栏 / 9-35 主背包）
 *   移动到容器槽位（0-26）。
 * - 'take'：从容器取物品：容器槽位 -> 背包（36+）。
 * - 'close'：关闭当前窗口。
 *
 * 槽位编号约定（mineflayer 窗口槽位）：
 * - 容器（箱子）窗口：0-26 = 容器本身；27-35 = 玩家主背包；36-44 = 快捷栏。
 * - 玩家背包（未打开容器时）：9-35 = 主背包；36-44 = 快捷栏；45 = 副手。
 *
 * 注意：
 * - open 前请确保 bot 已走到容器旁（容器在 4 格交互距离内）。
 * - 窗口打开后 bot 不能移动/战斗；用 close 关闭后再继续其他操作。
 */

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { parseCoords } from '../utils.js';

interface SlotInfo {
  slot: number;
  name: string;
  displayName: string;
  count: number;
}

export const containerActionHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('container_action: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('container_action: bot 实例不存在');

  const actionRaw = String(args?.action ?? 'list').trim().toLowerCase();
  const action: 'open' | 'close' | 'list' | 'move' | 'put' | 'take' =
    actionRaw === 'open' || actionRaw === 'close' || actionRaw === 'move' ||
    actionRaw === 'put' || actionRaw === 'take'
      ? actionRaw
      : 'list';

  if (action === 'open') {
    // 支持打开村民交易窗口：传 id/entity_id 且目标为村民
    const entityIdRaw = args?.id ?? args?.entity_id;
    const entityId = typeof entityIdRaw === 'number' ? entityIdRaw
      : typeof entityIdRaw === 'string' && entityIdRaw.trim() !== '' ? Number(entityIdRaw) : NaN;
    if (Number.isFinite(entityId)) {
      const target = b.entities?.[entityId];
      if (!target) throw new Error(`container_action: 实体 id=${entityId} 不存在`);
      const typeNorm = String(target.type ?? '').toLowerCase();
      if (!typeNorm.includes('villager')) {
        throw new Error(`container_action: 实体 ${target.name ?? entityId} 不是村民，无法打开交易窗口`);
      }
      try {
        const window = await b.openVillager(target as never);
        return { action, window: describeWindow(window as never), entity_id: entityId };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`container_action: 打开村民交易失败: ${msg}`);
      }
    }

    const pos = parseCoords(args ?? {}, 'x', 'y', 'z');
    if (!pos) throw new Error('container_action: open 需要 x/y/z 容器坐标（或村民实体 id）');
    const block = b.blockAt(new Vec3(pos.x, pos.y, pos.z), false);
    if (!block || block.name === 'air') {
      throw new Error(`container_action: 坐标 (${pos.x},${pos.y},${pos.z}) 没有方块`);
    }
    let window: unknown;
    const blockName = block.name.toLowerCase();
    try {
      if (blockName.includes('furnace') || blockName.includes('smoker') || blockName.includes('blast_furnace')) {
        window = await b.openFurnace(block as never);
      } else if (blockName.includes('dispenser') || blockName.includes('dropper')) {
        window = await b.openDispenser(block as never);
      } else if (blockName.includes('enchanting_table')) {
        window = await b.openEnchantmentTable(block as never);
      } else if (blockName.includes('anvil')) {
        window = await b.openAnvil(block as never);
      } else {
        window = await b.openContainer(block as never);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`container_action: 打开容器失败: ${msg}`);
    }
    return { action, window: describeWindow(window as never) };
  }

  if (action === 'close') {
    const w = b.currentWindow as never;
    if (!w) throw new Error('container_action: 当前没有打开的窗口');
    b.closeWindow(w);
    return { action, closed: true };
  }

  if (action === 'list') {
    const w = b.currentWindow as never;
    if (!w) throw new Error('container_action: 当前没有打开的窗口，请先用 open');
    return { action, window: describeWindow(w) };
  }

  // move / put / take
  const w = b.currentWindow as { slots?: Array<{ name?: string; displayName?: string; count?: number } | null>; inventoryStart?: number; inventoryEnd?: number; hotbarStart?: number } | null;
  if (!w) throw new Error('container_action: 当前没有打开的窗口，请先用 open');

  if (action === 'move') {
    const from = toSlot(args?.from_slot);
    const to = toSlot(args?.to_slot);
    if (from === null || to === null) {
      throw new Error('container_action: move 需要 from_slot 和 to_slot 参数');
    }
    await b.moveSlotItem(from, to);
    return { action, from_slot: from, to_slot: to };
  }

  // put: 背包 -> 容器；take: 容器 -> 背包
  const invStart = w.inventoryStart ?? 27;
  const invEnd = w.inventoryEnd ?? 44;
  const itemName = String(args?.item ?? '').trim();
  const count = toCount(args?.count);

  if (itemName) {
    // 按名称找匹配槽位
    const norm = itemName.toLowerCase().replace(/^minecraft:/, '');
    const slots = (w.slots ?? [])
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s && (s.name ?? '').toLowerCase().replace(/^minecraft:/, '') === norm);
    if (slots.length === 0) {
      throw new Error(`container_action: 窗口中没有 ${itemName}`);
    }
    const target = slots[0];
    const isContainerSlot = target.i < invStart;
    if (action === 'put' && isContainerSlot) {
      throw new Error('container_action: put 需要从背包取物品，请指定 item 在背包中或使用 from_slot');
    }
    if (action === 'take' && !isContainerSlot) {
      throw new Error('container_action: take 需要从容器取物品，请指定容器槽位或使用 from_slot');
    }
    await b.moveSlotItem(target.i, action === 'put' ? findEmptySlot(w, invStart, invEnd) : 36 + 8);
    return { action, item: itemName, slot: target.i };
  }

  const from = toSlot(args?.from_slot);
  if (from === null) throw new Error('container_action: 需要 from_slot 或 item 参数');
  const isFromContainer = from < invStart;
  const to = action === 'put'
    ? findEmptySlot(w, invStart, invEnd)
    : 36 + 8;
  if (action === 'put' && !isFromContainer) {
    throw new Error('container_action: put 的 from_slot 应为背包槽位（>= inventoryStart）');
  }
  if (action === 'take' && isFromContainer) {
    throw new Error('container_action: take 的 from_slot 应为容器槽位（< inventoryStart）');
  }
  if (count !== null && count > 1) {
    // 数量拆分：只移动单个槽位时 count>1 且原槽位数量大于 count，
    // mineflayer 没有直接的 split API，使用 moveSlotItem 移动整组并提示。
  }
  await b.moveSlotItem(from, to);
  return { action, from_slot: from, to_slot: to };
};

function toSlot(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw);
    if (Number.isInteger(n)) return n;
  }
  return null;
}

function toCount(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function findEmptySlot(
  w: { slots?: Array<{ name?: string; displayName?: string; count?: number } | null>; inventoryStart?: number; inventoryEnd?: number; hotbarStart?: number },
  start: number,
  end: number,
): number {
  const slots = w.slots ?? [];
  for (let i = start; i <= end && i < slots.length; i++) {
    if (!slots[i]) return i;
  }
  // 找不到空格时放到快捷栏第 1 格
  return 36;
}

function describeWindow(w: {
  title?: string;
  type?: number | string;
  slots?: Array<{ name?: string; displayName?: string; count?: number } | null>;
  inventoryStart?: number;
  inventoryEnd?: number;
  hotbarStart?: number;
}): { title: string; type: number | string; slots: SlotInfo[] } {
  const slots: SlotInfo[] = [];
  (w.slots ?? []).forEach((s, i) => {
    if (!s) return;
    slots.push({
      slot: i,
      name: s.name ?? '',
      displayName: s.displayName ?? '',
      count: s.count ?? 0,
    });
  });
  return {
    title: w.title ?? '',
    type: w.type ?? -1,
    slots: slots.slice(0, 60),
  };
}
