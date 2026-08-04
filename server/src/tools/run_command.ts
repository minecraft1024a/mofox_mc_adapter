/**
 * run_command 工具：执行 Minecraft 服务器命令。
 *
 * 接口约定（与 Python 端 RunCommandTool.execute 对齐）：
 *
 *   args = { command: string }   // 命令文本（可带或不带 '/' 前缀）
 *
 *   result:
 *     { sent: true, command: string }
 *
 * 对应玩家在聊天栏输入命令：如 /tp、/give、/gamemode、/time set day 等。
 * 底层与 send_chat 相同（bot.chat），但语义明确为"执行命令"。
 *
 * 注意：
 * - 命令是否生效取决于服务器权限（op / 命令权限等级）。非 op 玩家执行
 *   管理命令会收到 "You do not have permission" 之类的系统消息。
 * - 命令的输出（服务器返回文本）通过 bridge 的 system_message 事件回传，
 *   不在本工具返回值中；如需查看命令结果，请参考聊天记录/系统消息。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

export const runCommandHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('run_command: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('run_command: bot 实例不存在');

  const raw = String(args?.command ?? '').trim();
  if (!raw) throw new Error('run_command: 需要 command 参数');

  // 安全校验：按 security 配置（白名单/黑名单）拦截危险命令。
  // validateCommand 返回 {ok:false, reason} 时直接抛错，不发送到服务器。
  const check = bot.validateCommand(raw);
  if (!check.ok) {
    throw new Error(`run_command: 命令被拒绝 - ${check.reason}`);
  }

  const command = raw.startsWith('/') ? raw : `/${raw}`;
  b.chat(command);
  return { sent: true, command };
};
