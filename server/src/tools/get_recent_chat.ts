/**
 * get_recent_chat 工具：读取 bot 最近收到的聊天/系统消息缓冲。
 *
 * 接口约定（与 Python 端 GetRecentChatTool.execute 对齐）：
 *
 *   args = { limit?: number }   // 可选，默认 20，最大 50
 *
 *   result:
 *     { messages: [{ kind, from, message, timestamp }, ...] }
 *
 * 用途：让 LLM 在生成回复时能引用最近附近玩家说的话或系统事件，
 * 实现"记得刚才发生了什么"。缓冲在 bridge 端维护（环形数组，最多 50 条），
 * 不持久化，bot 重连后清空。
 */

import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

export const getRecentChatHandler: RpcHandler = (bot: MCBot, args) => {
  const limitRaw = Number(args?.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 50) : 20;
  const messages = bot.getRecentChat(limit);
  return { messages };
};
