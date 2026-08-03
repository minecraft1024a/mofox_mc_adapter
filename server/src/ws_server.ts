import { EventEmitter } from 'node:events';
import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { BridgeConfig, BridgeIncoming, BridgeOutgoing } from './types.js';
import { stringifyBridgeJson } from './utils.js';

type MessageHandler = (msg: BridgeIncoming, client: WebSocket) => void | Promise<void>;
type ClientHandler = (client: WebSocket) => void;

interface BridgeWSEvents {
  client_connected: ClientHandler;
  client_disconnected: ClientHandler;
  message: MessageHandler;
}

/**
 * WSServer：bridge 对 Python 适配器暴露的 WebSocket 服务端。
 *
 * 协议约定（JSON 文本帧）：
 * - 入站（Python -> bridge）：BridgeIncoming
 * - 出站（bridge -> Python）：BridgeOutgoing
 *
 * 鉴权：若 bridge.secret 非空，Python 端需在握手时携带 Authorization: Bearer <secret>。
 * 不鉴权时直接放行。
 */
export default class BridgeWSServer extends EventEmitter {
  private readonly options: BridgeConfig;
  private wss: WebSocketServer | null = null;
  private readonly clients: Set<WebSocket> = new Set();
  private secret = '';

  constructor(options: BridgeConfig) {
    super();
    this.options = options;
  }

  async start(): Promise<void> {
    const { host, port, path, secret } = this.options.bridge || {};
    this.secret = secret || '';
    this.wss = new WebSocketServer({
      host: host || '127.0.0.1',
      port: port || 8097,
      path: path || undefined,
      verifyClient: (info, cb) => this.verifyClient(info, cb),
    });
    await new Promise<void>((resolve, reject) => {
      this.wss!.on('listening', () => {
        const addr = this.wss!.address();
        const addrStr = typeof addr === 'string' ? addr : (addr ? `${addr.address}:${addr.port}` : 'unknown');
        console.log(`[ws] WebSocket 服务监听于 ${addrStr}${path || ''}`);
        resolve();
      });
      this.wss!.on('error', (err: Error) => {
        console.error('[ws] 启动失败:', err?.message || err);
        reject(err);
      });
    });
    this.wss.on('connection', (client, req) => this.handleConnection(client, req));
  }

  async stop(): Promise<void> {
    if (!this.wss) return;
    for (const client of this.clients) {
      try { client.close(1001, 'server_shutdown'); } catch { /* ignore */ }
    }
    this.clients.clear();
    await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
    this.wss = null;
    console.log('[ws] WebSocket 服务已关闭');
  }

  private verifyClient(info: { req?: IncomingMessage }, cb: (res: boolean, code?: number, message?: string) => void): void {
    if (!this.secret) { cb(true); return; }
    const auth = info.req?.headers?.authorization || '';
    const expected = `Bearer ${this.secret}`;
    if (auth === expected) { cb(true); return; }
    console.warn('[ws] 客户端鉴权失败');
    cb(false, 401, 'unauthorized');
  }

  private handleConnection(client: WebSocket, req: IncomingMessage): void {
    this.clients.add(client);
    const remote = req.socket?.remoteAddress;
    console.log(`[ws] 客户端已连接 (${remote || 'unknown'})，当前共 ${this.clients.size} 个`);
    client.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      let obj: unknown;
      try {
        const text = Buffer.isBuffer(raw)
          ? raw.toString()
          : Array.isArray(raw)
            ? Buffer.concat(raw as Buffer[]).toString()
            : String(raw);
        obj = JSON.parse(text);
      } catch (e) {
        const err = e as Error;
        console.warn('[ws] 收到非 JSON 消息:', err?.message || err);
        return;
      }
      this.emit('message', obj as BridgeIncoming, client);
    });
    client.on('close', () => {
      this.clients.delete(client);
      console.log(`[ws] 客户端断开，当前共 ${this.clients.size} 个`);
      this.emit('client_disconnected', client);
    });
    client.on('error', (err: Error) => {
      console.warn('[ws] 客户端错误:', err?.message || err);
    });
    this.emit('client_connected', client);
  }

  broadcast(obj: BridgeOutgoing): void {
    if (!this.wss || this.clients.size === 0) return;
    const data = stringifyBridgeJson(obj);
    for (const client of this.clients) {
      try {
        if (client.readyState === WebSocket.OPEN) client.send(data);
      } catch (e) {
        const err = e as Error;
        console.warn('[ws] 广播失败:', err?.message || err);
      }
    }
  }

  sendTo(client: WebSocket | null | undefined, obj: BridgeOutgoing): void {
    if (!client || client.readyState !== WebSocket.OPEN) return;
    try { client.send(stringifyBridgeJson(obj)); }
    catch (e) {
      const err = e as Error;
      console.warn('[ws] 单发失败:', err?.message || err);
    }
  }
}
