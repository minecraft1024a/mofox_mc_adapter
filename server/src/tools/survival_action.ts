/**
 * survival_action 工具：生存类操作（进食 / 钓鱼 / 重生）。
 *
 * 接口约定（与 Python 端 SurvivalActionTool.execute 对齐）：
 *
 *   args = { action: 'consume' | 'fish_start' | 'fish_status' | 'fish_stop' |
 *                    'respawn' | 'status',
 *            timeout_ms?: number }   // fish_start 可选，等待上钩的超时，默认 60000
 *
 *   result:
 *     consume     -> {action, consumed: true, held, health_before, health_after,
 *                     food_before, food_after}
 *     fish_start  -> {action, fishing: true, timeout_ms}
 *     fish_status -> {action, fishing: bool, elapsed_ms, caught?: {name, count}[],
 *                     new_items?: [...]}
 *     fish_stop   -> {action, fishing: false}
 *     respawn     -> {action, respawned: true, position}
 *     status      -> {action, alive, health, food, held}
 *
 * 各 action 语义（对应玩家生存操作）：
 * - 'consume'：bot.consume() 吃掉主手食物/喝药水。满饥饿时普通食物会报错。
 * - 'fish_start'：bot.fish() 开始钓鱼（需要手持钓鱼竿）。重复 start 会取消前一次，
 *   因此内部串行化。
 * - 'fish_status'：查询钓鱼状态；每次 start 记录开始时的背包物品快照，通过
 *   对比当前背包判断是否已钓到东西（mineflayer 没有直接的"上钩"事件回调）。
 * - 'fish_stop'：bot.fish() 的取消语义是再次调用 fish()（mineflayer 会取消
 *   前一次），因此 stop 通过再次触发 fish 实现并复位状态。
 * - 'respawn'：bot.respawn() 在死亡界面点击重生。
 * - 'status'：查询生命/饥饿/手持（不执行动作）。
 *
 * 注意：
 * - consume/fish 使用主手物品；请先用 equip_item 装备。
 * - 钓鱼期间 bot 不应移动；钓到鱼会自动进背包。
 * - 死亡后（health=0）需要 respawn 才能继续行动。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

type FishOutcome = 'idle' | 'fishing' | 'caught' | 'cancelled' | 'timeout' | 'error';

/** 每个 Bot 的钓鱼任务状态（避免重复 fish 互相取消）。 */
interface FishState {
  active: boolean;
  outcome: FishOutcome;
  error: string | null;
  started_at: number;
  timeout_ms: number;
  /** 开始钓鱼时的背包快照（含手持），用于检测是否钓到新物品。 */
  item_snapshot: Record<string, number>;
  /** 内部定时器句柄，超时自动 stop。 */
  timer: ReturnType<typeof setTimeout> | null;
}

const fishStates = new WeakMap<Bot, FishState>();

export const survivalActionHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('survival_action: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('survival_action: bot 实例不存在');

  const actionRaw = String(args?.action ?? 'status').trim().toLowerCase();
  const action: 'consume' | 'fish_start' | 'fish_status' | 'fish_stop' | 'respawn' | 'status' =
    actionRaw === 'consume' || actionRaw === 'fish_start' || actionRaw === 'fish_status' ||
    actionRaw === 'fish_stop' || actionRaw === 'respawn'
      ? actionRaw
      : 'status';

  if (action === 'status' || action === 'consume') {
    const healthBefore = b.health;
    const foodBefore = b.food;
    const held = describeHeld(b);

    if (action === 'consume') {
      if (!held || held.name === 'air') {
        throw new Error('survival_action: 主手没有物品，无法进食（请先 equip_item）');
      }
      try {
        await b.consume();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // 满饥饿时吃食物会报错，视为正常边界而非系统故障
        throw new Error(`survival_action: consume 失败: ${msg}`);
      }
      // mineflayer consume 是异步的，服务器回包后数值才会更新
      await delay(250);
      return {
        action,
        consumed: true,
        held,
        health_before: healthBefore,
        health_after: b.health,
        food_before: foodBefore,
        food_after: b.food,
      };
    }

    return {
      action,
      alive: b.health > 0,
      health: b.health,
      food: b.food,
      saturation: b.foodSaturation ?? null,
      held,
    };
  }

  if (action === 'fish_start') {
    const timeoutMs = clampNumber(args?.timeout_ms, 60000, 5000, 300000);
    const held = describeHeld(b);
    if (!held || !held.name.includes('fishing_rod')) {
      throw new Error('survival_action: 主手不是钓鱼竿，无法钓鱼（请先 equip_item fishing_rod）');
    }
    const state = ensureFishState(b);
    if (state.active) {
      return { action, fishing: true, already_fishing: true, timeout_ms: state.timeout_ms };
    }
    // 快照当前全部物品（背包 + 手持）
    state.item_snapshot = snapshotItems(b);
    state.active = true;
    state.outcome = 'fishing';
    state.error = null;
    state.started_at = Date.now();
    state.timeout_ms = timeoutMs;
    let fishPromise: Promise<void>;
    try {
      fishPromise = b.fish();
    } catch (err) {
      state.active = false;
      state.outcome = 'error';
      const msg = err instanceof Error ? err.message : String(err);
      state.error = msg;
      throw new Error(`survival_action: fish 启动失败: ${msg}`);
    }
    void fishPromise.then(() => {
      finishFish(state, 'caught');
    }).catch((err: unknown) => {
      if (state.outcome !== 'fishing') return;
      state.error = err instanceof Error ? err.message : String(err);
      finishFish(state, 'error');
    });
    state.timer = setTimeout(() => {
      const s = fishStates.get(b);
      if (s?.active) {
        stopFish(b, s, 'timeout');
      }
    }, timeoutMs);
    return { action, fishing: true, timeout_ms: timeoutMs };
  }

  if (action === 'fish_status') {
    const state = fishStates.get(b);
    if (!state || state.outcome === 'idle') {
      return { action, fishing: false, outcome: 'idle' };
    }
    const elapsed = Date.now() - state.started_at;
    const diff = diffItems(state.item_snapshot, snapshotItems(b));
    return {
      action,
      fishing: state.active,
      outcome: state.outcome,
      elapsed_ms: elapsed,
      timeout_ms: state.timeout_ms,
      caught: diff.length > 0 ? diff : undefined,
      error: state.error ?? undefined,
    };
  }

  if (action === 'fish_stop') {
    const state = fishStates.get(b);
    if (state?.active) {
      const diff = diffItems(state.item_snapshot, snapshotItems(b));
      stopFish(b, state, 'cancelled');
      return {
        action,
        fishing: false,
        outcome: state.outcome,
        caught: diff.length > 0 ? diff : undefined,
      };
    }
    return { action, fishing: false, outcome: state?.outcome ?? 'idle' };
  }

  if (action === 'respawn') {
    if (b.health > 0) {
      return { action, respawned: false, reason: 'bot 未死亡，无需重生' };
    }
    b.respawn();
    await delay(500);
    const pos = b.entity?.position;
    return {
      action,
      respawned: true,
      position: pos ? { x: pos.x, y: pos.y, z: pos.z } : null,
    };
  }

  throw new Error(`survival_action: 未知 action '${action}'`);
};

// ------------------------------------------------------------------
// 内部辅助
// ------------------------------------------------------------------

function ensureFishState(b: Bot): FishState {
  let s = fishStates.get(b);
  if (!s) {
    s = {
      active: false,
      outcome: 'idle',
      error: null,
      started_at: 0,
      timeout_ms: 60000,
      item_snapshot: {},
      timer: null,
    };
    fishStates.set(b, s);
  }
  return s;
}

function stopFish(b: Bot, state: FishState, outcome: 'cancelled' | 'timeout'): void {
  state.outcome = outcome;
  state.active = false;
  if (state.timer) { clearTimeout(state.timer); state.timer = null; }
  try { b.activateItem(); } catch { /* 收线失败仍保持本地任务已取消 */ }
}

function finishFish(state: FishState, outcome: 'caught' | 'error'): void {
  if (state.timer) { clearTimeout(state.timer); state.timer = null; }
  state.active = false;
  state.outcome = outcome;
}

/** 背包 + 手持物品快照：name -> 总数量。 */
function snapshotItems(b: Bot): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (it: { name?: string; count?: number } | null | undefined) => {
    if (!it || !it.name || it.name === 'air') return;
    out[it.name] = (out[it.name] ?? 0) + (it.count ?? 1);
  };
  add(b.heldItem);
  for (const slot of b.inventory?.slots ?? []) {
    add(slot as { name?: string; count?: number } | null);
  }
  return out;
}

/** 对比两个快照，返回新增物品（name -> 增加数量）。 */
function diffItems(
  before: Record<string, number>,
  after: Record<string, number>,
): { name: string; added: number }[] {
  const out: { name: string; added: number }[] = [];
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const name of names) {
    const added = (after[name] ?? 0) - (before[name] ?? 0);
    if (added > 0) out.push({ name, added });
  }
  return out;
}

function describeHeld(b: Bot): { name: string; displayName: string; count: number; slot: number } | null {
  const held = b.heldItem;
  if (!held) return null;
  return {
    name: held.name ?? '',
    displayName: held.displayName ?? '',
    count: held.count ?? 0,
    slot: held.slot ?? -1,
  };
}

function clampNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
