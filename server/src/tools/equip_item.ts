/**
 * equip_item 工具：装备物品/切换手持物品。
 *
 * 接口约定（与 Python 端 EquipItemTool.execute 对齐）：
 *
 *   args = { action?: 'equip' | 'quickbar' | 'unequip' | 'status',  // 默认 'equip'
 *            item?: string,       // 物品名/类型（equip 用，如 'iron_pickaxe'、'oak_planks'）
 *            destination?: string,// 'hand'|'head'|'torso'|'legs'|'feet'|'off-hand'，默认 'hand'
 *            slot?: number }      // 快捷栏槽位 0-8（quickbar 用）
 *
 *   result:
 *     { action, held: { name, displayName, count, slot } | null }
 *
 * 各 action 语义（对应玩家切换手持/穿戴）：
 * - 'equip'：bot.equip(item, destination) —— 从背包查找物品并装备到指定部位。
 *   destination='hand' 时等价于把该物品切到主手（自动选择快捷栏槽位）。
 * - 'quickbar'：bot.setQuickBarSlot(slot) —— 直接切换到快捷栏 0-8 号槽位。
 * - 'unequip'：bot.unequip(destination) —— 卸下指定部位的装备（物品回到背包）。
 * - 'status'：查询当前手持物品信息。
 *
 * 注意：
 * - equip 的 item 支持注册名（'minecraft:iron_pickaxe'/'iron_pickaxe'）或
 *   displayName（'Iron Pickaxe'）。
 * - 物品必须存在于背包（含快捷栏）中，否则报错。
 * - 穿戴盔甲需要 destination 为对应部位。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { normalizeMcName } from '../utils.js';

const EQUIP_DESTS = ['hand', 'head', 'torso', 'legs', 'feet', 'off-hand'] as const;
type EquipDest = (typeof EQUIP_DESTS)[number];

export const equipItemHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('equip_item: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('equip_item: bot 实例不存在');

  const actionRaw = String(args?.action ?? 'equip').trim().toLowerCase();
  const action: 'equip' | 'quickbar' | 'unequip' | 'status' =
    actionRaw === 'quickbar' || actionRaw === 'unequip' || actionRaw === 'status'
      ? actionRaw
      : 'equip';

  const heldInfo = b.heldItem
    ? { name: b.heldItem.name, displayName: b.heldItem.displayName, count: b.heldItem.count, slot: b.heldItem.slot }
    : null;

  if (action === 'status') {
    return { action, held: heldInfo };
  }

  if (action === 'quickbar') {
    const rawSlot = args?.slot;
    const slot = typeof rawSlot === 'number' ? rawSlot : typeof rawSlot === 'string' ? Number(rawSlot) : NaN;
    if (!Number.isInteger(slot) || slot < 0 || slot > 8) {
      throw new Error('equip_item: quickbar 槽位必须是 0-8 的整数');
    }
    b.setQuickBarSlot(slot);
    return { action, quickbar_slot: slot };
  }

  const destRaw = String(args?.destination ?? 'hand').trim().toLowerCase();
  const dest: EquipDest = EQUIP_DESTS.includes(destRaw as EquipDest) ? (destRaw as EquipDest) : 'hand';

  if (action === 'unequip') {
    await b.unequip(dest as never);
    return { action, destination: dest };
  }

  // action === 'equip'
  const itemName = String(args?.item ?? '').trim();
  if (!itemName) throw new Error('equip_item: equip 需要 item 参数（物品名）');

  const normalized = normalizeMcName(itemName);
  const inv = b.inventory;
  const item = inv.findInventoryItem ? inv.findInventoryItem(normalized as never, null, false) as never : undefined;
  if (!item) {
    throw new Error(`equip_item: 背包中没有 ${itemName}，请先用 view_inventory 确认`);
  }

  await b.equip(item, dest as never);
  return {
    action,
    destination: dest,
    equipped: { name: (item as { name?: string }).name ?? normalized },
  };
};
