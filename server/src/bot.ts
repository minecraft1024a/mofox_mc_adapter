import { EventEmitter } from 'node:events';
import type { Bot, BotOptions } from 'mineflayer';
import type { BridgeConfig, BotStatus } from './types.js';

export interface MCBotEvents {
  self_connected: (payload: {
    username: string;
    uuid: string;
    host: string;
    port: number;
    timestamp: number;
  }) => void;
  self_disconnected: (payload: { reason: string; timestamp: number }) => void;
  self_died: (payload: {
    username: string;
    uuid: string;
    timestamp: number;
  }) => void;
  self_respawned: (payload: {
    username: string;
    uuid: string;
    timestamp: number;
  }) => void;
  chat: (payload: {
    username: string;
    uuid: string;
    message: string;
    timestamp: number;
  }) => void;
  whisper: (payload: {
    from: string;
    to: string;
    uuid: string;
    message: string;
    timestamp: number;
  }) => void;
  system_message: (payload: {
    message: string;
    raw_kind: string;
    raw: Record<string, unknown>;
    timestamp: number;
  }) => void;
  error: (payload: { code: string; message: string; loggedIn?: boolean }) => void;
}

/**
 * MCBot：mineflayer 的轻量封装。
 *
 * 职责：
 * 1. 管理 mineflayer bot 的生命周期（连接、断开、重连）。
 * 2. 将 mineflayer 原始事件归一化为本插件协议事件并向上转发。
 * 3. 对外暴露稳定的同步方法（chat / quit / isOnline / getStatus 等），
 *    供 ws_server 在收到 Python 端 send_chat 或 RPC 请求时调用。
 *
 * 重连策略：当 MC 端断开且未主动退出时，按 reconnect.interval 间隔重试，
 * 受 reconnect.max_attempts 上限约束（0 表示无限）。
 */
export default class MCBot extends EventEmitter {
  private readonly options: BridgeConfig;
  private bot: Bot | null = null;
  private intentionalQuit = false;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly reconnectConfig: BridgeConfig['reconnect'];
  // 区分首次加入游戏与死亡重生：mineflayer 的 spawn 事件在两种情况下都会触发。
  // true 表示已发出过 self_connected，后续 spawn 视为 respawn。
  private hasSpawned = false;

  constructor(options: BridgeConfig) {
    super();
    this.options = options;
    this.reconnectConfig = options.reconnect || { enabled: false, interval: 5000, max_attempts: 0 };
  }

  isOnline(): boolean {
    return this.bot !== null && this.bot.player !== undefined;
  }

  username(): string {
    return this.bot?.player?.username || this.options.minecraft.username;
  }

  uuid(): string {
    return this.bot?.player?.uuid || '';
  }

  getStatus(): BotStatus {
    if (!this.bot) {
      return {
        online: false,
        username: this.options.minecraft.username,
        host: this.options.minecraft.host,
        port: this.options.minecraft.port,
      };
    }
    const entity = (this.bot.entity || {}) as unknown as Record<string, unknown>;
    const position = entity.position as { x: number; y: number; z: number } | undefined;
    const experience = (this.bot.experience || {}) as { level?: number };
    const game = (this.bot.game || {}) as { gameMode?: string };
    return {
      online: true,
      username: this.username(),
      uuid: this.uuid(),
      host: this.options.minecraft.host,
      port: this.options.minecraft.port,
      health: this.bot.health ?? null,
      food: this.bot.food ?? null,
      saturation: this.bot.foodSaturation ?? null,
      level: experience.level ?? null,
      position: position ? { x: position.x, y: position.y, z: position.z } : null,
      dimension: entity.dimension ?? null,
      game_mode: game.gameMode ?? null,
    };
  }

  async connect(): Promise<void> {
    this.intentionalQuit = false;
    this.reconnectAttempts = 0;
    this.hasSpawned = false;
    await this.spawnBot();
  }

  private async spawnBot(): Promise<void> {
    const mineflayer = (await import('mineflayer')).default;
    const mc = this.options.minecraft;
    // mineflayer 在运行时接受 version=false 表示自动协商版本，
    // 但其 .d.ts 仅声明 version: string。这里通过 Omit + 重声明放宽签名。
    type CreateBotOptions = Omit<BotOptions, 'version'> & { version?: string | false };
    const botOpts: CreateBotOptions = {
      host: mc.host,
      port: mc.port,
      username: mc.username,
      auth: mc.auth || 'offline',
      version: mc.version || false,
      hideErrors: mc.hideErrors ?? false,
    };
    console.log(
      `[bot] 正在连接 MC 服务器 ${mc.host}:${mc.port} (username=${mc.username}, auth=${botOpts.auth})`
    );
    const bot = mineflayer.createBot(botOpts as BotOptions);
    this.bot = bot;
    this.bindBotEvents(bot);
  }

  private bindBotEvents(bot: Bot): void {
    bot.on('spawn', () => {
      this.reconnectAttempts = 0;
      const payload = {
        username: this.username(),
        uuid: this.uuid(),
        host: this.options.minecraft.host,
        port: this.options.minecraft.port,
        timestamp: Date.now(),
      };
      if (!this.hasSpawned) {
        // 首次加入游戏：发出 self_connected。
        this.hasSpawned = true;
        console.log(`[bot] 已加入游戏: ${payload.username} (${payload.uuid || 'no uuid'})`);
        this.emit('self_connected', payload);
      } else {
        // 死亡后重生：mineflayer 的 spawn 事件会再次触发，
        // 但此时并非真正"加入游戏"，避免误导适配器。
        console.log(`[bot] 已重生: ${payload.username} (${payload.uuid || 'no uuid'})`);
        this.emit('self_respawned', {
          username: payload.username,
          uuid: payload.uuid,
          timestamp: payload.timestamp,
        });
      }
    });

    bot.on('death', () => {
      const username = this.username();
      const uuid = this.uuid();
      console.log(`[bot] 死亡: ${username} (${uuid || 'no uuid'})`);
      this.emit('self_died', { username, uuid, timestamp: Date.now() });
    });

    bot.on('chat', (username: string, message: string) => {
      if (username === bot.username) return;
      this.emit('chat', {
        username,
        uuid: this.lookupUuid(username),
        message,
        timestamp: Date.now(),
      });
    });

    bot.on('whisper', (username: string, message: string) => {
      this.emit('whisper', {
        from: username,
        to: bot.username,
        uuid: this.lookupUuid(username),
        message,
        timestamp: Date.now(),
      });
    });

    bot.on('playerJoined', (player: { username?: string }) => {
      if (!player || !player.username) return;
      this.emit('system_message', {
        message: `${player.username} 加入了游戏`,
        raw_kind: 'player_joined',
        raw: { username: player.username },
        timestamp: Date.now(),
      });
    });

    bot.on('playerLeft', (player: { username?: string }) => {
      if (!player || !player.username) return;
      this.emit('system_message', {
        message: `${player.username} 离开了游戏`,
        raw_kind: 'player_left',
        raw: { username: player.username },
        timestamp: Date.now(),
      });
    });

    bot.on('kicked', (reason: unknown, loggedIn: boolean) => {
      const reasonText = typeof reason === 'string' ? reason : JSON.stringify(reason);
      console.warn(`[bot] 被踢出 (loggedIn=${loggedIn}): ${reasonText}`);
      this.emit('error', { code: 'kicked', message: reasonText, loggedIn });
    });

    bot.on('error', (err: Error) => {
      console.error('[bot] 错误:', err?.message || err);
      this.emit('error', { code: 'bot_error', message: err?.message || String(err) });
    });

    bot.on('end', () => {
      console.log('[bot] 连接结束');
      this.bot = null;
      this.hasSpawned = false;
      this.emit('self_disconnected', { reason: 'end', timestamp: Date.now() });
      if (!this.intentionalQuit && this.reconnectConfig.enabled) {
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const max = this.reconnectConfig.max_attempts || 0;
    this.reconnectAttempts += 1;
    if (max > 0 && this.reconnectAttempts > max) {
      console.error(`[bot] 已达最大重连次数 ${max}，停止重连`);
      this.emit('error', { code: 'reconnect_exhausted', message: `已达最大重连次数 ${max}` });
      return;
    }
    const interval = this.reconnectConfig.interval || 5000;
    console.log(`[bot] ${interval}ms 后尝试第 ${this.reconnectAttempts} 次重连...`);
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.spawnBot();
      } catch (e) {
        const err = e as Error;
        console.error('[bot] 重连失败:', err?.message || err);
        this.scheduleReconnect();
      }
    }, interval);
  }

  private lookupUuid(username: string): string {
    try {
      const players = (this.bot?.players || {}) as Record<string, { uuid?: string } | undefined>;
      return players[username]?.uuid || '';
    } catch {
      return '';
    }
  }

  chat(message: string): void {
    if (!this.bot) throw new Error('bot 未连接，无法发送聊天');
    this.bot.chat(String(message));
  }

  whisper(username: string, message: string): void {
    if (!this.bot) throw new Error('bot 未连接，无法发送私聊');
    this.bot.whisper(String(username), String(message));
  }

  async quit(reason = 'disconnect'): Promise<void> {
    this.intentionalQuit = true;
    this.hasSpawned = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.bot) {
      try {
        this.bot.quit(reason);
      } catch (e) {
        const err = e as Error;
        console.warn('[bot] quit 异常:', err?.message || err);
      }
      this.bot = null;
    }
  }
}
