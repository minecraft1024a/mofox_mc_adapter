/**
 * 实体进阶操作：精确交互点、实体物品放置和骑乘载具控制。
 */

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { findEntity, parseCoords } from '../utils.js';

export const advancedEntityActionHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('advanced_entity_action: bot 未连接');
  const b = (bot as unknown as { bot: Bot | null }).bot;
  if (!b) throw new Error('advanced_entity_action: bot 实例不存在');

  const action = String(args?.action ?? 'vehicle_status').trim().toLowerCase();
  if (action === 'vehicle_status') {
    const vehicle = (b as unknown as { vehicle?: EntityLike | null }).vehicle;
    return { action, mounted: !!vehicle, vehicle: vehicle ? describeEntity(vehicle) : null };
  }
  if (action === 'vehicle_move') {
    const vehicle = (b as unknown as { vehicle?: EntityLike | null }).vehicle;
    if (!vehicle) throw new Error('advanced_entity_action: bot 当前未骑乘载具');
    const left = clampNumber(args?.left, 0, -1, 1);
    const forward = clampNumber(args?.forward, 0, -1, 1);
    b.moveVehicle(left, forward);
    return { action, left, forward, vehicle: describeEntity(vehicle) };
  }

  if (action === 'place_entity') {
    const pos = parseCoords(args, 'x', 'y', 'z');
    if (!pos) throw new Error('advanced_entity_action: place_entity 需要参考方块 x/y/z');
    const block = b.blockAt(new Vec3(pos.x, pos.y, pos.z), false);
    if (!block || block.name === 'air') {
      throw new Error(`advanced_entity_action: 参考坐标 (${pos.x},${pos.y},${pos.z}) 没有方块`);
    }
    const face = parseVector(args, 'face_x', 'face_y', 'face_z', { x: 0, y: 1, z: 0 });
    const entity = await b.placeEntity(block, new Vec3(face.x, face.y, face.z));
    return { action, reference_block: block.name, face, entity: describeEntity(entity as EntityLike) };
  }

  if (action === 'activate_at') {
    const entity = resolveEntity(b, args);
    const fallback = entity.position
      ? { x: entity.position.x, y: entity.position.y + 1, z: entity.position.z }
      : { x: 0, y: 0, z: 0 };
    const point = parseVector(args, 'x', 'y', 'z', fallback);
    await b.activateEntityAt(entity as never, new Vec3(point.x, point.y, point.z));
    return { action, point, entity: describeEntity(entity) };
  }

  throw new Error(`advanced_entity_action: 未知 action '${action}'`);
};

interface EntityLike {
  id: number;
  name?: string;
  displayName?: string;
  type?: string;
  position?: { x: number; y: number; z: number };
}

function resolveEntity(b: Bot, args: Record<string, unknown>): EntityLike {
  const rawId = args?.id ?? args?.entity_id;
  const id = typeof rawId === 'number' ? rawId : Number(rawId);
  const target = String(args?.target ?? '').trim();
  const entity = Number.isFinite(id) ? findEntity(b, id) : findEntity(b, target);
  if (!entity) {
    throw new Error(`advanced_entity_action: 找不到目标实体 (id=${Number.isFinite(id) ? id : '-'}, target=${target || '-'})`);
  }
  return entity as EntityLike;
}

function describeEntity(entity: EntityLike): Record<string, unknown> {
  return {
    id: entity.id,
    name: entity.name ?? '',
    display_name: entity.displayName ?? '',
    type: entity.type ?? '',
    position: entity.position ? { ...entity.position } : null,
  };
}

function parseVector(
  args: Record<string, unknown>,
  xKey: string,
  yKey: string,
  zKey: string,
  fallback: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  return {
    x: finiteNumber(args[xKey], fallback.x),
    y: finiteNumber(args[yKey], fallback.y),
    z: finiteNumber(args[zKey], fallback.z),
  };
}

function clampNumber(raw: unknown, fallback: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, finiteNumber(raw, fallback)));
}

function finiteNumber(raw: unknown, fallback: number): number {
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(value) ? value : fallback;
}