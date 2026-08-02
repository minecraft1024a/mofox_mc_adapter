/**
 * place_block 工具：放置手持方块。
 *
 * 接口约定（与 Python 端 PlaceBlockTool.execute 对齐）：
 *
 *   args = { x: number, y: number, z: number,  // 参考方块坐标（放置在其相邻面）
 *            face?: string }                    // 'top'|'bottom'|'north'|'south'|'east'|'west'
 *
 *   result:
 *     { placed: true,
 *       reference_block: { name, displayName, position },
 *       face: 'top'|'bottom'|'north'|'south'|'east'|'west' }
 *
 * 对应玩家右键放置方块：手持方块（由 equip_item 选择），点击参考方块的
 * 指定面，新方块生成在参考方块与该面相邻的位置。
 *
 * 注意：
 * - 参考方块必须在放置距离内（约 5 格），且 bot 视线可达该面。
 * - 若目标位置已有方块（非空气/非可替换方块），放置会失败。
 * - 放置成功后 bot 手持数量减 1；手持为空时放置失败。
 */

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { parseCoords, parseFaceVector } from '../utils.js';

export const placeBlockHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('place_block: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('place_block: bot 实例不存在');

  const pos = parseCoords(args ?? {}, 'x', 'y', 'z');
  if (!pos) throw new Error('place_block: 无效的坐标参数，需要 x/y/z');

  const faceVec = parseFaceVector(String(args?.face ?? 'top'));
  if (!faceVec) {
    throw new Error("place_block: 无效的 face，应为 'top'/'bottom'/'north'/'south'/'east'/'west'");
  }

  const referenceBlock = b.blockAt(new Vec3(pos.x, pos.y, pos.z), false);
  if (!referenceBlock || referenceBlock.name === 'air') {
    throw new Error(`place_block: 参考方块 (${pos.x},${pos.y},${pos.z}) 不存在（空气）`);
  }

  const held = b.heldItem;
  if (!held || held.name === 'air') {
    throw new Error('place_block: bot 手持没有可放置的方块，请先用 equip_item 装备');
  }

  await b.placeBlock(referenceBlock as never, new Vec3(faceVec.x, faceVec.y, faceVec.z));
  return {
    placed: true,
    reference_block: {
      name: referenceBlock.name,
      displayName: referenceBlock.displayName,
      position: { x: referenceBlock.position.x, y: referenceBlock.position.y, z: referenceBlock.position.z },
    },
    face: String(args?.face ?? 'top'),
    held: { name: held.name, count: held.count },
  };
};
