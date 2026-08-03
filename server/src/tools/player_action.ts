/**
 * 玩家动作：鞘翅起飞、绝对视角、快捷栏选择和告示牌写入。
 */

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { parseBool, parseCoords } from '../utils.js';

export const playerActionHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('player_action: bot 未连接');
  const b = (bot as unknown as { bot: Bot | null }).bot;
  if (!b) throw new Error('player_action: bot 实例不存在');

  const action = String(args?.action ?? 'status').trim().toLowerCase();
  if (action === 'status') {
    return {
      action,
      yaw: b.entity.yaw,
      pitch: b.entity.pitch,
      quick_bar_slot: b.quickBarSlot,
      using_held_item: b.usingHeldItem,
      sleeping: b.isSleeping,
      controls: b.controlState,
    };
  }
  if (action === 'look') {
    const yaw = finiteNumber(args?.yaw, b.entity.yaw);
    const pitch = Math.min(Math.PI / 2, Math.max(-Math.PI / 2, finiteNumber(args?.pitch, b.entity.pitch)));
    const force = parseBool(args?.force, true);
    await b.look(yaw, pitch, force);
    return { action, yaw: b.entity.yaw, pitch: b.entity.pitch, force };
  }
  if (action === 'select_hotbar') {
    const slot = integerInRange(args?.slot, 0, 8);
    if (slot === null) throw new Error('player_action: select_hotbar 的 slot 应为 0-8');
    b.setQuickBarSlot(slot);
    return { action, slot, held: describeHeld(b) };
  }
  if (action === 'elytra_fly') {
    await b.elytraFly();
    return { action, started: true, position: describePosition(b.entity.position) };
  }
  if (action === 'update_sign') {
    const pos = parseCoords(args, 'x', 'y', 'z');
    if (!pos) throw new Error('player_action: update_sign 需要 x/y/z');
    const block = b.blockAt(new Vec3(pos.x, pos.y, pos.z), false);
    if (!block || !block.name.includes('sign')) {
      throw new Error(`player_action: 坐标 (${pos.x},${pos.y},${pos.z}) 不是告示牌`);
    }
    const text = String(args?.text ?? '');
    const back = parseBool(args?.back, false);
    b.updateSign(block, text, back);
    return { action, position: pos, text, back };
  }

  throw new Error(`player_action: 未知 action '${action}'`);
};

function describeHeld(b: Bot): Record<string, unknown> | null {
  const item = b.heldItem;
  return item ? { name: item.name, display_name: item.displayName, count: item.count, slot: item.slot } : null;
}

function describePosition(position: { x: number; y: number; z: number }): Record<string, number> {
  return { x: position.x, y: position.y, z: position.z };
}

function integerInRange(raw: unknown, min: number, max: number): number | null {
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function finiteNumber(raw: unknown, fallback: number): number {
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(value) ? value : fallback;
}