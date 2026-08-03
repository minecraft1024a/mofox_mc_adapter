/**
 * item_transfer 工具：物品精确转移 / 窗口点击 / 写书。
 *
 * 接口约定（与 Python 端 ItemTransferTool.execute 对齐）：
 *
 *   args = { action: 'move' | 'click' | 'write_book',
 *            from_slot?: number, to_slot?: number, count?: number,  // move
 *            slot?: number, mouse_button?: 0|1|2, mode?: number,   // click
 *            item_slot?: number, pages?: string[] }                // write_book
 *
 *   result:
 *     move       -> {action, from_slot, to_slot, count, moved: true}
 *     click      -> {action, slot, mouse_button, mode, clicked: true}
 *     write_book -> {action, slot, pages, written: true}
 *
 * 各 action 语义：
 * - 'move'：在当前打开窗口中精确搬运 count 个物品。基于 mineflayer
 *   window.transfer()（比 moveSlotItem 支持数量拆分）。from_slot/to_slot
 *   为窗口槽位编号（与 container_action list 返回一致）。
 * - 'click'：底层 clickWindow(slot, mouseButton, mode) 直通，用于
 *   窗口内任意交互（如 2=shift 快速转移、40=背包切换等）。mode 0=普通点击，
 *   1=shift 点击，2=数字键，3=中间键，4=拖拽。
 * - 'write_book'：把 pages 写入指定槽位的书与笔（writable_book）。
 *   每页最多 14 行、每行 20 字符（mineflayer 自动截断处理）。
 *
 * 注意：
 * - 前两个 action 需要已打开窗口（container_action/workstation_action open）。
 * - 'move' 优先于 container_action 的 put/take（后者为整组移动）。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

interface WindowLike {
  slots?: Array<{
    name?: string;
    type: number;
    metadata: number;
    count: number;
    stackSize: number;
  } | null>;
  inventoryStart?: number;
  inventoryEnd?: number;
}

export const itemTransferHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('item_transfer: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('item_transfer: bot 实例不存在');

  const actionRaw = String(args?.action ?? 'move').trim().toLowerCase();
  const action: 'move' | 'click' | 'write_book' =
    actionRaw === 'click' || actionRaw === 'write_book' ? actionRaw : 'move';

  if (action === 'write_book') {
    return writeBook(b, args);
  }

  const w = (b.currentWindow ?? null) as WindowLike | null;
  if (!w) throw new Error('item_transfer: 当前没有打开的窗口，请先 open');

  if (action === 'move') {
    const from = toSlot(args?.from_slot);
    const to = toSlot(args?.to_slot);
    if (from === null || to === null) {
      throw new Error('item_transfer: move 需要 from_slot 和 to_slot 参数');
    }
    if (from === to) {
      throw new Error('item_transfer: from_slot 和 to_slot 不能相同');
    }
    const count = toCount(args?.count, null);
    const slotCount = w.slots?.length ?? 0;
    if (from < 0 || from >= slotCount || to < 0 || to >= slotCount) {
      throw new Error(`item_transfer: 槽位超出范围，应为 0-${Math.max(0, slotCount - 1)}`);
    }
    const srcItem = w.slots?.[from];
    const dstItem = w.slots?.[to];
    if (!srcItem) {
      throw new Error(`item_transfer: 源槽 ${from} 没有物品`);
    }
    if (dstItem && (dstItem.type !== srcItem.type || dstItem.metadata !== srcItem.metadata)) {
      throw new Error(`item_transfer: 目标槽 ${to} 包含不同物品 ${dstItem.name ?? dstItem.type}`);
    }
    const dstSpace = dstItem
      ? Math.max(0, dstItem.stackSize - dstItem.count)
      : srcItem.stackSize;
    if (count !== null && count > srcItem.count) {
      throw new Error(`item_transfer: 源槽 ${from} 数量不足，需要 ${count}，只有 ${srcItem.count}`);
    }
    if (count !== null && count > dstSpace) {
      throw new Error(`item_transfer: 目标槽 ${to} 容量不足，需要 ${count}，只能容纳 ${dstSpace}`);
    }
    const actualCount = count ?? Math.min(srcItem.count, dstSpace);
    if (actualCount <= 0) {
      throw new Error(`item_transfer: 无法转移（源槽 ${from} 无物品或目标槽 ${to} 已满）`);
    }
    await b.transfer({
      window: b.currentWindow!,
      itemType: srcItem.type,
      metadata: srcItem.metadata,
      sourceStart: from,
      sourceEnd: from + 1,
      destStart: to,
      destEnd: to + 1,
      count: actualCount,
    });
    return { action, from_slot: from, to_slot: to, count: actualCount, moved: true };
  }

  // click
  const slot = toSlot(args?.slot);
  if (slot === null) throw new Error('item_transfer: click 需要 slot 参数');
  const mouseButton = toInt(args?.mouse_button, 0);
  const mode = toInt(args?.mode, 0);
  await b.clickWindow(slot, mouseButton, mode);
  return { action, slot, mouse_button: mouseButton, mode, clicked: true };
};

// ------------------------------------------------------------------
// 内部辅助
// ------------------------------------------------------------------

async function writeBook(
  b: Bot,
  args: Record<string, unknown>,
): Promise<{ action: string; slot: number; pages: string[]; written: boolean }> {
  const slot = toSlot(args?.item_slot);
  if (slot === null) throw new Error('item_transfer: write_book 需要 item_slot（背包槽位 0-44）');
  if (slot < 0 || slot > 44) {
    throw new Error('item_transfer: write_book 的 item_slot 应为 0-44');
  }
  const pagesRaw = args?.pages;
  const pages = Array.isArray(pagesRaw)
    ? pagesRaw.map(p => String(p)).filter(p => p.length > 0)
    : [];
  if (pages.length === 0) {
    throw new Error('item_transfer: write_book 需要非空 pages 数组');
  }
  if (pages.length > 100) {
    throw new Error('item_transfer: write_book 最多 100 页');
  }
  const item = b.inventory?.slots?.[slot];
  if (!item || (item as { name?: string }).name !== 'writable_book') {
    throw new Error(`item_transfer: 槽位 ${slot} 不是书与笔（writable_book），请先合成/放入`);
  }
  const botAny = b as unknown as { writeBook?: (slot: number, pages: string[]) => Promise<void> };
  if (typeof botAny.writeBook !== 'function') {
    throw new Error('item_transfer: 当前 mineflayer 版本不支持 writeBook');
  }
  await botAny.writeBook(slot, pages);
  return { action: 'write_book', slot, pages, written: true };
}

function toSlot(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw);
    if (Number.isInteger(n)) return n;
  }
  return null;
}

function toCount(raw: unknown, fallback: number | null): number | null {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function toInt(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isInteger(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw);
    if (Number.isInteger(n)) return n;
  }
  return fallback;
}
