/**
 * view_inventory 工具：查看 bot 当前背包内容。
 *
 * 接口约定（与 Python 端 ViewInventoryTool.execute 对齐）：
 *
 *   args = {} (无参数)
 *
 *   result:
 *     { held_item: {slot,name,displayName,count,durability?,maxDurability?} | null,
 *       armor: [{slot:'head'|'chest'|'legs'|'feet', name, displayName}],
 *       inventory: [{slot,name,displayName,count,durability?,maxDurability?}],
 *       free_slots: number,
 *       total_slots: number }
 *
 * 本处理器直接读取 mineflayer 的 bot.inventory / bot.heldItem，
 * 不经过 MCBot 中间层（保持工具层自包含）。
 */

import type { Bot } from 'mineflayer';
import type { Item } from 'prismarine-item';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

export const viewInventoryHandler: RpcHandler = async (bot: MCBot) => {
  if (!bot.isOnline()) throw new Error('view_inventory: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('view_inventory: bot 实例不存在');

  const inv = b.inventory;
  const items = inv.items();
  // Player inventory 总槽位 = 非空槽位数 + 空槽位数。
  // mineflayer 的 inventory.items() 返回非空槽位；emptySlotCount()
  // 返回空槽位。两者相加即为总槽位（背包 27 + 快捷栏 9 = 36）。
  const totalSlots = items.length + inv.emptySlotCount();
  const armorSlotNames: Record<number, string> = {
    5: 'head',
    6: 'chest',
    7: 'legs',
    8: 'feet',
  };

  const armor: { slot: string; name: string; displayName: string }[] = [];
  const inventory: {
    slot: number;
    name: string;
    displayName: string;
    count: number;
    durability: number | null;
    maxDurability: number | null;
  }[] = [];

  for (const item of items) {
    const slot = item.slot;
    const base = {
      name: item.name,
      displayName: item.displayName,
    };
    if (slot >= 5 && slot <= 8) {
      armor.push({ slot: armorSlotNames[slot] ?? `slot_${slot}`, ...base });
    } else if (slot >= 0 && slot < totalSlots) {
      inventory.push(toItemInfo(item));
    }
  }

  // 空槽计数：直接调用 mineflayer 的 emptySlotCount()。
  const freeSlots = inv.emptySlotCount();

  const heldItem = b.heldItem ? toItemInfo(b.heldItem) : null;

  return {
    held_item: heldItem,
    armor,
    inventory,
    free_slots: freeSlots,
    total_slots: totalSlots,
  };
};

/** 把 prismarine-item Item 序列化为 JSON 友好的字典。 */
function toItemInfo(item: Item): {
  slot: number;
  name: string;
  displayName: string;
  count: number;
  durability: number | null;
  maxDurability: number | null;
} {
  return {
    slot: item.slot,
    name: item.name,
    displayName: item.displayName,
    count: item.count,
    durability: item.maxDurability ? item.maxDurability - item.durabilityUsed : null,
    maxDurability: item.maxDurability || null,
  };
}
