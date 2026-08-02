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
  // inventory.items() 已只返回玩家主背包与快捷栏中的非空物品。
  // Item.slot 是窗口绝对槽位号（主背包 9-35、快捷栏 36-44），
  // 不能拿它与容量 36 比较，否则会漏掉整个快捷栏。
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
    inventory.push(toItemInfo(item));
  }

  // 装备槽不属于 inventory.items() 的玩家物品栏范围，需要直接读取窗口槽位。
  for (const [slotText, slotName] of Object.entries(armorSlotNames)) {
    const item = inv.slots[Number(slotText)];
    if (item) {
      armor.push({ slot: slotName, name: item.name, displayName: item.displayName });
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
