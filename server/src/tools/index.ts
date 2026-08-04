/**
 * Bridge 工具注册表。
 *
 * 设计：
 * - 每个 "工具" 是一个独立的 ``.ts`` 文件，``export`` 一个 ``RpcHandler``。
 * - 本文件统一聚合所有工具处理器，并以 ``method`` 名登记到 HANDLERS 表。
 * - ws 层（src/index.ts）只需 ``import { TOOL_HANDLERS } from './tools/index.js'``
 *   并展开到自己的 HANDLERS，无需逐个工具 import。
 *
 * 与配置的关系：
 * - 工具层的 RPC 处理器**总是注册**（bridge 端不区分谁会调用、是否启用）。
 * - "工具是否启用" 的语义在 Python 端（Neo-MoFox Tool 组件层）实现：
 *   bridge 不感知工具开关，仅暴露能力。Python 端通过插件配置决定是否
 *   注册对应的 BaseTool 子类到 LLM tool 调度器。
 *
 * 工具组织：
 * - 每个工具处理器的完整编排逻辑（含 mineflayer API 调用）自包含在
 *   对应的 ``<name>.ts`` 文件中，不依赖 MCBot 的中间层方法。
 * - 例外：``goto_position`` 依赖 MCBot 的 pathfinder 辅助方法
 *   （``startGoto`` / ``stopGoto`` / ``getGotoState``），因为寻路目标
 *   状态需要与 bot 生命周期绑定（bot 退出时清理）。
 * - 共享工具函数放在 ``src/utils.ts``。
 *
 * 新增工具步骤：
 * 1. 在 ``src/tools/`` 下创建 ``<name>.ts``，``export`` 一个 ``RpcHandler``。
 * 2. 在本文件的 ``TOOL_HANDLERS`` 表中登记 ``method`` 名 -> handler。
 * 3. 在 Python 端 ``tools_plugin/tools/<name>.py`` 创建对应的 BaseTool 子类，
 *   并在 ``tools_plugin/plugin.py`` 中按配置开关注册。
 */

import type MCBot from '../bot.js';
import { activateBlockHandler } from './activate_block.js';
import { advancedEntityActionHandler } from './advanced_entity_action.js';
import { attackEntityHandler } from './attack_entity.js';
import { breakBlockHandler } from './break_block.js';
import { collectItemHandler } from './collect_item.js';
import { containerActionHandler } from './container_action.js';
import { communicationActionHandler } from './communication_action.js';
import { craftItemHandler } from './craft_item.js';
import { doTaskHandler } from './do_task.js';
import { dropItemHandler } from './drop_item.js';
import { equipItemHandler } from './equip_item.js';
import { exploreAreaHandler } from './explore_area.js';
import { followPlayerHandler } from './follow_player.js';
import { getChunkContextHandler } from './get_chunk_context.js';
import { getSurroundingsHandler } from './get_surroundings.js';
import { gotoNearestHandler } from './goto_nearest.js';
import { gotoPositionHandler } from './goto_position.js';
import { getRecentChatHandler } from './get_recent_chat.js';
import { interactEntityHandler } from './interact_entity.js';
import { itemTransferHandler } from './item_transfer.js';
import { lookAtHandler } from './look_at.js';
import { observationActionHandler } from './observation_action.js';
import { placeBlockHandler } from './place_block.js';
import { playerActionHandler } from './player_action.js';
import { runCommandHandler } from './run_command.js';
import { setControlsHandler } from './set_controls.js';
import { sleepActionHandler } from './sleep_action.js';
import { swingArmHandler } from './swing_arm.js';
import { survivalActionHandler } from './survival_action.js';
import { taskSchedulerStatusHandler } from './task_scheduler_rpc.js';
import { useItemHandler } from './use_item.js';
import { viewInventoryHandler } from './view_inventory.js';
import { workstationActionHandler } from './workstation_action.js';

/** RPC 处理器类型：与 src/index.ts 中的 RpcHandler 等价。 */
export type RpcHandler = (bot: MCBot, args: Record<string, unknown>) => Promise<unknown> | unknown;

/**
 * 工具 RPC 处理器表。
 *
 * key   = bridge rpc method 名（Python 端通过 adapter_command action 调用）
 * value = 处理器函数
 *
 * bridge 总是注册全部工具方法；是否对外暴露给 LLM 由 Python 端配置决定。
 */
export const TOOL_HANDLERS: Record<string, RpcHandler> = {
  follow_player: followPlayerHandler,
  view_inventory: viewInventoryHandler,
  get_chunk_context: getChunkContextHandler,
  get_surroundings: getSurroundingsHandler,
  break_block: breakBlockHandler,
  goto_position: gotoPositionHandler,
  goto_nearest: gotoNearestHandler,
  collect_item: collectItemHandler,
  explore_area: exploreAreaHandler,
  do_task: doTaskHandler,
  // ---- 调度器状态诊断（仅供 Python 端使用，不暴露给 LLM）----
  task_scheduler_status: taskSchedulerStatusHandler,
  craft_item: craftItemHandler,
  // ---- 原版 MC 交互能力（左右键/交互/按键/命令）----
  attack_entity: attackEntityHandler,
  interact_entity: interactEntityHandler,
  advanced_entity_action: advancedEntityActionHandler,
  activate_block: activateBlockHandler,
  use_item: useItemHandler,
  place_block: placeBlockHandler,
  equip_item: equipItemHandler,
  drop_item: dropItemHandler,
  set_controls: setControlsHandler,
  look_at: lookAtHandler,
  run_command: runCommandHandler,
  container_action: containerActionHandler,
  item_transfer: itemTransferHandler,
  workstation_action: workstationActionHandler,
  sleep_action: sleepActionHandler,
  survival_action: survivalActionHandler,
  player_action: playerActionHandler,
  observation_action: observationActionHandler,
  communication_action: communicationActionHandler,
  swing_arm: swingArmHandler,
  // ---- 聊天上下文查询（供 LLM 注入最近消息）----
  get_recent_chat: getRecentChatHandler,
};
