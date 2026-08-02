/**
 * interact_entity 工具：右键交互指定实体。
 *
 * 接口约定（与 Python 端 InteractEntityTool.execute 对齐）：
 *
 *   args = { action?: 'activate' | 'use_on' | 'mount' | 'dismount',  // 默认 'activate'
 *            target?: string,  // 实体名/类型（如 'villager'、'sheep'、玩家名）
 *            id?: number }     // 实体 id（get_surroundings 返回），优先于 target
 *
 *   result:
 *     { action, entity: { id, name, displayName, type, position } }
 *
 * 各 action 语义（对应玩家右键行为）：
 * - 'activate'：bot.activateEntity(entity) —— 空手/物品右键点实体
 *   （打开村民交易、喂食动物、与生物交互等，具体行为由服务器决定）。
 * - 'use_on'：bot.useOn(entity) —— 对手持物品作用目标实体（如用剪刀剪羊毛、
 *   用桶挤奶、用鞍骑猪等）。注意 mineflayer 的 useOn 与 activateEntity 行为
 *   接近，服务器端会根据手持物品决定实际效果。
 * - 'mount'：bot.mount(entity) —— 骑乘可骑乘实体（马/猪/船等）。
 * - 'dismount'：bot.dismount() —— 从当前骑乘物上下来。
 *
 * 注意：
 * - 交互需要目标在玩家交互距离内（约 4 格）；过远时建议先用 goto_position 靠近。
 * - 村民交易需要打开窗口后另行处理（容器/交易工具），本工具只负责右键动作。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { findEntity } from '../utils.js';

export const interactEntityHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('interact_entity: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('interact_entity: bot 实例不存在');

  const actionRaw = String(args?.action ?? 'activate').trim().toLowerCase();
  const action: 'activate' | 'use_on' | 'mount' | 'dismount' =
    actionRaw === 'use_on' || actionRaw === 'mount' || actionRaw === 'dismount'
      ? actionRaw
      : 'activate';

  if (action === 'dismount') {
    const vehicle = (b as unknown as { vehicle?: unknown }).vehicle;
    if (!vehicle) throw new Error('interact_entity: bot 当前没有骑乘任何实体');
    b.dismount();
    return { action, dismounted: true };
  }

  const rawId = args?.id;
  const id = typeof rawId === 'number' ? rawId : typeof rawId === 'string' && rawId.trim() !== '' ? Number(rawId) : NaN;
  const target = String(args?.target ?? '').trim();

  const entity = Number.isFinite(id) ? findEntity(b, id) : findEntity(b, target);
  if (!entity) {
    throw new Error(`interact_entity: 找不到目标实体 (id=${Number.isFinite(id) ? id : '-'}, target=${target || '-'})`);
  }

  if (action === 'activate') {
    await b.activateEntity(entity as never);
  } else if (action === 'use_on') {
    b.useOn(entity as never);
  } else if (action === 'mount') {
    b.mount(entity as never);
  }

  return {
    action,
    entity: {
      id: entity.id,
      name: entity.name ?? '',
      displayName: entity.displayName ?? '',
      type: entity.type ?? '',
      position: entity.position ? { x: entity.position.x, y: entity.position.y, z: entity.position.z } : null,
    },
  };
};
