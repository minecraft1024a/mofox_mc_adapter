/**
 * 通信操作：聊天、私聊、命令补全、等待消息和资源包响应。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { parseBool } from '../utils.js';

export const communicationActionHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('communication_action: bot 未连接');
  const b = (bot as unknown as { bot: Bot | null }).bot;
  if (!b) throw new Error('communication_action: bot 实例不存在');

  const action = String(args?.action ?? 'chat').trim().toLowerCase();
  if (action === 'chat') {
    const message = requiredText(args?.message, 'message');
    b.chat(message);
    return { action, message, sent: true };
  }
  if (action === 'whisper') {
    const username = requiredText(args?.username ?? args?.target, 'username');
    const message = requiredText(args?.message, 'message');
    b.whisper(username, message);
    return { action, username, message, sent: true };
  }
  if (action === 'tab_complete') {
    const text = requiredText(args?.text, 'text');
    const assumeCommand = parseBool(args?.assume_command, false);
    const sendBlockInSight = parseBool(args?.send_block_in_sight, false);
    const timeout = clampInteger(args?.timeout_ms, 5000, 100, 30000);
    const matches = await b.tabComplete(text, assumeCommand, sendBlockInSight, timeout);
    return { action, text, matches };
  }
  if (action === 'await_message') {
    const patternsRaw = args?.patterns;
    const patterns = Array.isArray(patternsRaw)
      ? patternsRaw.map(String).filter(Boolean)
      : [requiredText(args?.message ?? args?.pattern, 'pattern')];
    const timeout = clampInteger(args?.timeout_ms, 30000, 100, 300000);
    const message = await withTimeout(b.awaitMessage(...patterns), timeout);
    return { action, patterns, message };
  }
  if (action === 'resource_pack') {
    const accept = parseBool(args?.accept, true);
    if (accept) b.acceptResourcePack();
    else b.denyResourcePack();
    return { action, accepted: accept };
  }

  throw new Error(`communication_action: 未知 action '${action}'`);
};

function requiredText(raw: unknown, name: string): string {
  const value = String(raw ?? '').trim();
  if (!value) throw new Error(`communication_action: 需要非空 ${name}`);
  return value;
}

function clampInteger(raw: unknown, fallback: number, min: number, max: number): number {
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`等待消息超时（${timeoutMs}ms）`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}