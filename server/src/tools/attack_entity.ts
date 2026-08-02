/**
 * attack_entity 工具：左键攻击指定实体。
 *
 * 接口约定（与 Python 端 AttackEntityTool.execute 对齐）：
 *
 *   args = { target?: string,  // 实体名/类型（如 'cow'、'zombie'、玩家名）
 *            id?: number }     // 实体 id（get_surroundings 返回），优先于 target
 *
 *   result:
 *     { attacked: true,
 *       entity: { id, name, displayName, type, position } }
 *
 * 本处理器读取 mineflayer 的 entities 表，按 id 精确匹配或名称/类型模糊匹配
 * （复用 utils.findEntity），命中后调用 bot.attack(entity)。
 *
 * 注意：
 * - 攻击需要目标在玩家交互距离内（约 3 格）；过远时建议先用 goto_position 靠近。
 * - bot.attack 是立即返回的动作，实际伤害由服务器判定。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { findEntity } from '../utils.js';

export const attackEntityHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('attack_entity: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('attack_entity: bot 实例不存在');

  const rawId = args?.id;
  const id = typeof rawId === 'number' ? rawId : typeof rawId === 'string' && rawId.trim() !== '' ? Number(rawId) : NaN;
  const target = String(args?.target ?? '').trim();

  const entity = Number.isFinite(id) ? findEntity(b, id) : findEntity(b, target);
  if (!entity) {
    throw new Error(`attack_entity: 找不到目标实体 (id=${Number.isFinite(id) ? id : '-'}, target=${target || '-'})`);
  }

  b.attack(entity as never);
  return {
    attacked: true,
    entity: {
      id: entity.id,
      name: entity.name ?? '',
      displayName: entity.displayName ?? '',
      type: entity.type ?? '',
      position: entity.position ? { x: entity.position.x, y: entity.position.y, z: entity.position.z } : null,
    },
  };
};
