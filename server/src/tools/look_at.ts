/**
 * look_at 工具：让 bot 看向指定位置。
 *
 * 接口约定（与 Python 端 LookAtTool.execute 对齐）：
 *
 *   args = { x?: number, y?: number, z?: number,  // 目标坐标（与 bot 位置之差）
 *            target?: string,  // 实体名/类型/id（可选，看向实体）
 *            force?: boolean } // 是否立即转头（默认 true）
 *
 *   result:
 *     { looked_at: { x, y, z }, yaw, pitch, entity?: { id, name } }
 *
 * 对应玩家转动视角：让 bot 面向指定方向（常用于挖掘/放置/交互前的朝向，
 * 或与玩家对视）。
 *
 * 注意：
 * - 坐标语义为"相对 bot 的位置偏移"（如 {x: 5, y: 0, z: 0} 表示看向右方 5 格）；
 *   若想看向绝对坐标，请传 target 实体或先用 get_status 获取 bot 坐标。
 * - 也可传 target 实体（名称/类型/id），自动计算相对偏移。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { Vec3 } from 'vec3';
import { findEntity, parseBool, parseCoords } from '../utils.js';

export const lookAtHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('look_at: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('look_at: bot 实例不存在');

  const selfPos = b.entity?.position;
  if (!selfPos) throw new Error('look_at: bot 位置未知');

  const force = parseBool(args?.force, true);

  let point: { x: number; y: number; z: number };
  let entityInfo: { id: number; name: string } | undefined;

  // 优先按实体查找
  const target = String(args?.target ?? '').trim();
  const rawId = args?.id;
  const id = typeof rawId === 'number' ? rawId : typeof rawId === 'string' && rawId.trim() !== '' ? Number(rawId) : NaN;
  if (target || Number.isFinite(id)) {
    const entity = Number.isFinite(id) ? findEntity(b, id) : findEntity(b, target);
    if (!entity || !entity.position) {
      throw new Error(`look_at: 找不到目标实体 (${target || id})`);
    }
    point = { x: entity.position.x, y: entity.position.y, z: entity.position.z };
    entityInfo = { id: entity.id, name: entity.name ?? '' };
  } else {
    // 相对偏移坐标
    const rel = parseCoords(args ?? {}, 'x', 'y', 'z');
    if (!rel) throw new Error('look_at: 需要 target 实体或 x/y/z 相对坐标');
    point = { x: selfPos.x + rel.x, y: selfPos.y + rel.y, z: selfPos.z + rel.z };
  }

  // 看向目标点上方（眼睛高度），避免看向脚底
  await b.lookAt(new Vec3(point.x, point.y + 1.6, point.z), force);

  return {
    looked_at: { x: point.x, y: point.y, z: point.z },
    yaw: Math.round(b.entity.yaw * 100) / 100,
    pitch: Math.round(b.entity.pitch * 100) / 100,
    entity: entityInfo,
  };
};
