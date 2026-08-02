/**
 * activate_block 工具：右键激活指定方块。
 *
 * 接口约定（与 Python 端 ActivateBlockTool.execute 对齐）：
 *
 *   args = { x: number, y: number, z: number }   // 目标方块坐标
 *
 *   result:
 *     { activated: true,
 *       block: { name, displayName, position, distance } }
 *
 * 对应玩家右键行为：开门/关门、按按钮、拉拉杆、打开箱子/熔炉/工作台、
 * 使用床/音符盒/耕地等。mineflayer 的 bot.activateBlock 会先自动移动视线
 * 到方块方向（除非不可达）。
 *
 * 注意：
 * - 方块必须在交互距离内（约 4 格），且 bot 视线可达。
 * - 打开容器类方块后，可通过 container_action 工具查看/移动物品。
 * - 本工具只做右键动作，打开的工作台/箱子窗口不会自动关闭。
 */

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { distance3d, parseCoords } from '../utils.js';

export const activateBlockHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('activate_block: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('activate_block: bot 实例不存在');

  const pos = parseCoords(args ?? {}, 'x', 'y', 'z');
  if (!pos) throw new Error('activate_block: 无效的坐标参数，需要 x/y/z');

  const block = b.blockAt(new Vec3(pos.x, pos.y, pos.z), false);
  if (!block || block.name === 'air') {
    throw new Error(`activate_block: 坐标 (${pos.x},${pos.y},${pos.z}) 处没有可交互方块`);
  }

  const selfPos = b.entity?.position;
  const distance = selfPos ? distance3d(selfPos, block.position) : -1;

  await b.activateBlock(block as never);
  return {
    activated: true,
    block: {
      name: block.name,
      displayName: block.displayName,
      position: { x: block.position.x, y: block.position.y, z: block.position.z },
      distance: Math.round(distance * 100) / 100,
    },
  };
};
