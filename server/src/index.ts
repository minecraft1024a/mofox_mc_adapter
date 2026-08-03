import MCBot from './bot.js';
import BridgeWSServer from './ws_server.js';
import { readConfig } from './config.js';
import { TOOL_HANDLERS, type RpcHandler } from './tools/index.js';
import type { BridgeConfig, RpcRequestPayload, BridgeOutgoing } from './types.js';
import type { WebSocket } from 'ws';
import { stringifyBridgeJson } from './utils.js';

/**
 * Bridge 主入口。
 *
 * 1. 加载配置（config.json / 环境变量 / 默认值合并）。
 * 2. 启动 MCBot 与 BridgeWSServer。
 * 3. 将 bot 事件桥接为 WebSocket 出站消息。
 * 4. 将 WebSocket 入站消息路由到 bot（send_chat）或 RPC 处理器。
 *
 * RPC 拓展约定：
 * - Python 端发送 { type: "rpc", id, method, args } 调用 bridge 暴露的方法。
 * - bridge 通过 { type: "rpc_response", id, success, result|error } 返回结果。
 * - 基础 RPC 方法直接登记在下方的 BASE_HANDLERS 表；工具层 RPC 处理器
 *   统一由 ``src/tools/index.ts`` 的 TOOL_HANDLERS 提供，会被合并到
 *   HANDLERS 中。工具层方法总是注册——是否对 LLM 可见由 Python 端
 *   的 Tool 组件配置决定，bridge 不感知工具开关。
 */

/**
 * 基础 RPC 方法（非工具类）。
 *
 * ping / get_status / send_chat 是 bridge 的"协议级"能力，不属于任何工具，
 * 也不受工具开关影响。Python 端可随时调用，例如健康检查或适配器自检。
 */
const BASE_HANDLERS: Record<string, RpcHandler> = {
  ping: async (bot) => ({ pong: true, username: bot.username(), online: bot.isOnline() }),
  get_status: async (bot) => bot.getStatus(),
  send_chat: async (bot, args) => {
    const message = String(args?.message ?? '');
    if (!message) throw new Error('message 不能为空');
    bot.chat(message);
    return { sent: true };
  },
};

/**
 * 完整 RPC 方法表：基础方法 + 工具方法。
 *
 * 工具方法来自 ``src/tools/index.ts`` 的 TOOL_HANDLERS，bridge 总是注册
 * 全部工具 RPC——工具启用/禁用的语义在 Python 端实现。
 */
const HANDLERS: Record<string, RpcHandler> = { ...BASE_HANDLERS, ...TOOL_HANDLERS };

async function handleRpc(rpc: RpcRequestPayload, client: WebSocket | undefined, bot: MCBot): Promise<void> {
  const { id, method, args = {} } = rpc;
  if (!id || !method) return;
  const handler = HANDLERS[method];
  const respond = (payload: BridgeOutgoing): void => {
    if (!client) return;
    try { client.send(stringifyBridgeJson(payload)); } catch (e) { console.warn('[bridge] rpc_response 发送失败:', (e as Error).message); }
  };
  try {
    if (!handler) throw new Error(`未知 method: ${method}`);
    const result = await handler(bot, args || {});
    respond({ type: 'rpc_response', id, success: true, result });
  } catch (e) {
    const err = e as Error;
    respond({
      type: 'rpc_response', id, success: false,
      error: { code: 'rpc_error', message: err?.message || String(err) },
    });
  }
}

async function main(): Promise<void> {
  const configPath = process.argv[2] || process.env.MC_BRIDGE_CONFIG;
  const config: BridgeConfig = readConfig(configPath);

  const bot = new MCBot(config);
  const ws = new BridgeWSServer(config);

  ws.on('client_connected', (client) => {
    if (bot.isOnline()) {
      ws.sendTo(client, {
        type: 'self_connected',
        username: bot.username(),
        uuid: bot.uuid(),
        host: config.minecraft.host,
        port: config.minecraft.port,
        timestamp: Date.now(),
      });
    }
  });

  bot.on('self_connected', (data) => ws.broadcast({ type: 'self_connected', ...data }));
  bot.on('self_disconnected', (data) => ws.broadcast({ type: 'self_disconnected', ...data }));
  bot.on('self_died', (data) => ws.broadcast({ type: 'self_died', ...data }));
  bot.on('self_respawned', (data) => ws.broadcast({ type: 'self_respawned', ...data }));
  bot.on('chat', (data) => ws.broadcast({ type: 'chat', ...data }));
  bot.on('whisper', (data) => ws.broadcast({ type: 'whisper', ...data }));
  bot.on('system_message', (data) => ws.broadcast({ type: 'system_message', ...data }));
  bot.on('error', (data) => ws.broadcast({ type: 'error', ...data }));

  ws.on('message', async (obj, client) => {
    switch (obj?.type) {
      case 'send_chat': {
        try {
          const message = String(obj.message ?? '');
          if (message) bot.chat(message);
        } catch (e) {
          const err = e as Error;
          ws.sendTo(client, {
            type: 'error', code: 'send_chat_failed',
            message: err?.message || String(err), timestamp: Date.now(),
          });
        }
        break;
      }
      case 'rpc':
        await handleRpc(obj, client, bot);
        break;
      default:
        console.warn('[bridge] 未知消息类型:', obj?.type);
    }
  });

  await ws.start();
  bot.connect().catch((e: Error) => {
    console.error('[bridge] bot 初始连接失败:', e?.message || e);
  });

  let shuttingDown = false;
  const shutdown = async (sig: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[bridge] ${sig} received, shutting down...`);
    try { await bot.quit('bridge_shutdown'); } catch { /* ignore */ }
    try { await ws.stop(); } catch { /* ignore */ }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((e) => {
  console.error('[bridge] 致命错误:', e);
  process.exit(1);
});
