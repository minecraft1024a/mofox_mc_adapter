/**
 * drop_item 工具：丢弃背包中的物品。
 *
 * 接口约定（与 Python 端 DropItemTool.execute 对齐）：
 *
 *   args = { item?: string,   // 物品名/类型（如 'dirt'、'oak_log'）
 *            count?: number,  // 丢弃数量（默认全部），1-64
 *            slot?: number }  // 指定背包槽位（可选，优先于 item）
 *
 *   result:
 *     { dropped: true, item: { name, displayName, count }, slot }
 *
 * 对应玩家按 Q 键丢弃物品：从背包/快捷栏找出指定物品（或指定槽位），
 * 丢弃指定数量（默认整组）。
 *
 * 注意：
 * - 优先用 slot 精确指定槽位（view_inventory 返回的 slot）；否则按名称查找。
 * - 丢弃后物品以掉落物形式出现在地上（可以用 get_surroundings 看到）。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { normalizeMcName } from '../utils.js';

export const dropItemHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('drop_item: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('drop_item: bot 实例不存在');

  // 解析数量
  const rawCount = args?.count;
  let count: number | null = null;
  if (rawCount !== undefined && rawCount !== null && rawCount !== '') {
    const parsed = typeof rawCount === 'number' ? rawCount : Number(rawCount);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 64) {
      throw new Error('drop_item: count 必须是 1-64 的整数');
    }
    count = parsed;
  }

  // 按槽位找
  const rawSlot = args?.slot;
  const slot = typeof rawSlot === 'number' ? rawSlot : typeof rawSlot === 'string' && rawSlot.trim() !== '' ? Number(rawSlot) : NaN;

  type ItemLike = { name?: string; displayName?: string; count?: number; slot?: number; type?: number };
  let item: ItemLike | null = null;

  if (Number.isInteger(slot)) {
    item = b.inventory.slots[slot] as unknown as ItemLike | null;
    if (!item) throw new Error(`drop_item: 槽位 ${slot} 为空`);
  } else {
    const itemName = String(args?.item ?? '').trim();
    if (!itemName) throw new Error('drop_item: 需要 item（物品名）或 slot（槽位）参数');
    const normalized = normalizeMcName(itemName);
    const found = (b.inventory.slots as unknown as (ItemLike | null)[]).find((s) => {
      if (!s) return false;
      return normalizeMcName(s.name ?? '') === normalized || normalizeMcName(s.displayName ?? '') === normalized;
    });
    if (!found) throw new Error(`drop_item: 背包中没有 ${itemName}，请先用 view_inventory 确认`);
    item = found;
  }

  const itemCount = item.count ?? 1;
  if (count === null || count >= itemCount) {
    // 丢整组
    await b.tossStack(item as never);
  } else {
    // 丢指定数量：用 tossStack 后无法控制数量，改用 toss(itemType, metadata, count)
    await b.toss(item.type as number, null, count);
  }

  return {
    dropped: true,
    item: {
      name: item.name ?? '',
      displayName: item.displayName ?? '',
      count: count === null ? itemCount : count,
    },
    slot: item.slot ?? -1,
  };
};
