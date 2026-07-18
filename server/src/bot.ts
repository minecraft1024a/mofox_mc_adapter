import { EventEmitter } from 'node:events';
import type { Bot, BotOptions } from 'mineflayer';
import type { BridgeConfig, BotStatus } from './types.js';

/**
 * MC 实体名（translate key）到中文显示名的映射。
 * 死亡消息中 with[1] 击杀者若为生物，结构为 { translate: "entity.xxx.name" }，
 * 若 prismarine-chat 的 toString() 未能解析（locale 缺失等），用此表兜底。
 * 仅覆盖常见致命生物；未命中时回退到 translate key 本身。
 */
const ENTITY_NAME_MAP: Record<string, string> = {
  'entity.zombie.name': '僵尸',
  'entity.skeleton.name': '骷髅',
  'entity.creeper.name': '苦力怕',
  'entity.spider.name': '蜘蛛',
  'entity.cave_spider.name': '洞穴蜘蛛',
  'entity.enderman.name': '末影人',
  'entity.ender_dragon.name': '末影龙',
  'entity.wither.name': '凋零怪',
  'entity.wither_skeleton.name': '凋零骷髅',
  'entity.blaze.name': '烈焰人',
  'entity.ghast.name': '恶魂',
  'entity.magma_cube.name': '岩浆怪',
  'entity.slime.name': '史莱姆',
  'entity.witch.name': '女巫',
  'entity.pillager.name': '掠夺者',
  'entity.vindicator.name': '唤魔者',
  'entity.evoker.name': '唤魔者',
  'entity.vex.name': '恼鬼',
  'entity.ravager.name': '劫掠兽',
  'entity.phantom.name': '幻翼',
  'entity.drowned.name': '溺尸',
  'entity.husk.name': '尸壳',
  'entity.stray.name': '流髑',
  'entity.shulker.name': '潜影贝',
  'entity.guardian.name': '守卫者',
  'entity.elder_guardian.name': '远古守卫者',
  'entity.piglin_brute.name': '猪灵蛮兵',
  'entity.piglin.name': '猪灵',
  'entity.hoglin.name': '疣猪兽',
  'entity.zoglin.name': '僵尸疣猪兽',
  'entity.warden.name': '监守者',
  'entity.allay.name': '悦灵',
  'entity.wolf.name': '狼',
  'entity.iron_golem.name': '铁傀儡',
  'entity.snow_golem.name': '雪傀儡',
  'entity.bee.name': '蜜蜂',
  'entity.fox.name': '狐狸',
  'entity.panda.name': '熊猫',
  'entity.polar_bear.name': '北极熊',
  'entity.axolotl.name': '美西螈',
  'entity.goat.name': '山羊',
  'entity.llama.name': '羊驼',
  'entity.trader_llama.name': '行商羊驼',
  'entity.donkey.name': '驴',
  'entity.horse.name': '马',
  'entity.mule.name': '骡',
  'entity.parrot.name': '鹦鹉',
  'entity.cat.name': '猫',
  'entity.ocelot.name': '豹猫',
  'entity.villager.name': '村民',
  'entity.villager_golem.name': '铁傀儡',
  'entity.snowman.name': '雪傀儡',
};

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
    killer?: string;
    death_message?: string;
    cause?: string;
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
  // 死亡消息配对：mineflayer 的 message 事件（含死亡消息）实际先于 death 事件
  // 触发，因此这里维护一个最近死亡消息缓存 + 待决标志 + 超时窗口的组合策略：
  // 1. message 事件收到本人死亡消息时，若 death 事件已触发（pending=true）则
  //    立即配对发出；否则缓存该消息等 death 事件到达。
  // 2. death 事件触发时，若缓存有效（在窗口内）则立即配对发出；否则启动超时
  //    等待新的死亡消息。
  private pendingDeathMessage = false;
  private deathMessageTimer: NodeJS.Timeout | null = null;
  private lastDeathMessage: { killer: string; deathMessage: string; cause: string; ts: number } | null = null;
  // 缓存有效期：死亡消息最多缓存 10 秒，超时视为过期（可能是上一局残留）。
  private static readonly DEATH_MESSAGE_CACHE_TTL_MS = 10_000;
  // 超时窗口：death 事件后等待新死亡消息的最长时间，超时按无 killer 兜底。
  private static readonly DEATH_MESSAGE_TIMEOUT_MS = 2000;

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
      // mineflayer 的 death 事件不携带死亡消息文本。MC 服务器推送的死亡消息
      // 实际通过 message 事件先到达（mineflayer 内部时序：message 在 death 之前）。
      // 因此先查缓存：若窗口内已收到本人死亡消息，立即配对发出；否则启动超时
      // 等待（兜底场景，例如服务器未发送死亡消息）。
      const username = this.username();
      const uuid = this.uuid();
      const cached = this.popCachedDeathMessage();
      if (cached) {
        console.log(
          `[bot] death 事件触发: ${username} (${uuid || 'no uuid'})，命中缓存死亡消息: killer=${cached.killer || '<none>'} cause=${cached.cause}`
        );
        this.emitSelfDied(cached.killer, cached.deathMessage, cached.cause);
        return;
      }
      console.log(
        `[bot] death 事件触发: ${username} (${uuid || 'no uuid'})，等待死亡消息 (最多 ${MCBot.DEATH_MESSAGE_TIMEOUT_MS}ms)`
      );
      this.pendingDeathMessage = true;
      if (this.deathMessageTimer) clearTimeout(this.deathMessageTimer);
      this.deathMessageTimer = setTimeout(() => {
        this.deathMessageTimer = null;
        if (!this.pendingDeathMessage) return;
        // 超时窗口内未收到死亡消息，按无 killer 兜底发出。
        console.warn(
          `[bot] 未在 ${MCBot.DEATH_MESSAGE_TIMEOUT_MS}ms 内收到死亡消息，按无 killer 兜底: ${username}`
        );
        this.pendingDeathMessage = false;
        this.emitSelfDied('', '', 'death.attack.generic');
      }, MCBot.DEATH_MESSAGE_TIMEOUT_MS);
    });

    bot.on('message', (jsonMsg: unknown, position: string) => {
      this.logIncomingMessage('message', jsonMsg, position);
      this.handleDeathMessage(jsonMsg);
    });

    // 未匹配的消息（可能是无 translate 字段的纯文本死亡消息）
    bot.on('unmatchedMessage', (stringMsg: string, jsonMsg: unknown) => {
      this.logIncomingMessage('unmatchedMessage', jsonMsg, '');
      this.handleUnmatchedDeathMessage(stringMsg, jsonMsg);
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

  /**
   * 检测 MC 服务器推送的死亡消息并与待决的 death 事件配对。
   *
   * 死亡消息的 JSON 结构示例（prismarine-chat）：
   *   { translate: "death.attack.player",
   *     with: [ {text: "Victim"}, {text: "Killer"} ] }
   *   { translate: "death.attack.fall",
   *     with: [ {text: "Victim"} ] }  // 环境死亡，无 with[1]
   *   { translate: "death.fell.accident.generic",
   *     with: [ {text: "Victim"} ] }  // 摔落相关
   *
   * with[0] 是受害者名称，with[1]（若存在）是击杀者。
   *
   * 注意：translate 前缀匹配 ``death.`` 而非 ``death.attack.``，
   * 以覆盖 ``death.fell.*`` 等其他死亡消息子类型。
   */
  /**
   * 记录每条入站消息。当存在待决 death 事件时强制打印（用于排查死亡消息未配对），
   * 否则按 MC_BRIDGE_DEBUG_MESSAGE 环境变量开关打印，避免正常聊天刷屏。
   */
  private logIncomingMessage(eventName: string, jsonMsg: unknown, position: string): void {
    const forceLog = this.pendingDeathMessage;
    const debugOn = process.env.MC_BRIDGE_DEBUG_MESSAGE === '1';
    if (!forceLog && !debugOn) return;
    try {
      const text = typeof (jsonMsg as { toString?: () => string })?.toString === 'function'
        ? (jsonMsg as { toString: () => string }).toString()
        : '';
      const jsonStr = JSON.stringify(jsonMsg);
      const tag = forceLog ? '[pending-death]' : '[debug]';
      const posInfo = position ? ` pos=${position}` : '';
      console.log(
        `[bot] ${tag} ${eventName}: text=${text || '<empty>'}${posInfo} json=${jsonStr}`
      );
    } catch {
      console.log(`[bot] ${eventName}: <unprintable>`);
    }
  }

  /**
   * 处理无 translate 字段的纯文本死亡消息。
   * 部分 MOD 服或代理服会重写死亡消息为纯文本，无法通过 translate 配对。
   * 与 handleDeathMessage 一致：death 事件未触发时缓存，已触发则立即配对。
   */
  private handleUnmatchedDeathMessage(stringMsg: string, _jsonMsg: unknown): void {
    const selfUsername = this.username();
    if (!selfUsername) return;
    const text = stringMsg || '';
    if (!text.includes(selfUsername)) return;
    // 命中：将原始文本作为 death_message，killer/cause 留空
    if (this.pendingDeathMessage) {
      console.log(
        `[bot] 通过 unmatchedMessage 兜底配对死亡消息: text=${text} self=${selfUsername}`
      );
      this.pendingDeathMessage = false;
      if (this.deathMessageTimer) {
        clearTimeout(this.deathMessageTimer);
        this.deathMessageTimer = null;
      }
      this.emitSelfDied('', text, 'death.attack.generic');
    } else {
      this.lastDeathMessage = {
        killer: '',
        deathMessage: text,
        cause: 'death.attack.generic',
        ts: Date.now(),
      };
      console.log(
        `[bot] 缓存 unmatchedMessage 死亡消息等待 death 事件: text=${text} self=${selfUsername}`
      );
    }
  }

  private handleDeathMessage(jsonMsg: unknown): void {
    const msg = jsonMsg as {
      translate?: unknown;
      with?: unknown;
      toString?: () => string;
    };
    const translate = msg.translate;
    if (typeof translate !== 'string' || !translate.startsWith('death.')) {
      return;
    }
    // 检测到死亡攻击消息，记录原始结构便于排查配对失败问题
    const withArr = msg.with;
    if (!Array.isArray(withArr) || withArr.length === 0) {
      console.warn(`[bot] 死亡消息无 with 数组: translate=${translate}`);
      return;
    }
    const victim = this.extractMessageText(withArr[0]);
    const selfUsername = this.username();
    const killer = withArr.length >= 2 ? this.extractMessageText(withArr[1]) : '';
    const deathMessage =
      typeof msg.toString === 'function'
        ? msg.toString()
        : '';

    if (this.pendingDeathMessage) {
      // death 事件已触发且正在等待死亡消息：立即配对发出
      console.log(
        `[bot] 死亡消息配对成功: translate=${translate} victim=${victim} killer=${killer || '<none>'} death_message=${deathMessage || '<empty>'}`
      );
      this.pendingDeathMessage = false;
      if (this.deathMessageTimer) {
        clearTimeout(this.deathMessageTimer);
        this.deathMessageTimer = null;
      }
      this.emitSelfDied(killer, deathMessage, translate);
    } else {
      // death 事件尚未触发（mineflayer 的 message 在 death 之前），
      // 缓存死亡消息等待 death 事件到达后配对。
      this.lastDeathMessage = {
        killer,
        deathMessage,
        cause: translate,
        ts: Date.now(),
      };
      console.log(
        `[bot] 缓存死亡消息等待 death 事件: translate=${translate} victim=${victim} killer=${killer || '<none>'}`
      );
    }
  }

  /**
   * 取出并清空缓存中的本人死亡消息。
   * 若缓存不存在或已过期（超过 DEATH_MESSAGE_CACHE_TTL_MS）则返回 null。
   */
  private popCachedDeathMessage(): { killer: string; deathMessage: string; cause: string } | null {
    const cached = this.lastDeathMessage;
    this.lastDeathMessage = null;
    if (!cached) return null;
    const age = Date.now() - cached.ts;
    if (age > MCBot.DEATH_MESSAGE_CACHE_TTL_MS) {
      console.warn(`[bot] 缓存死亡消息已过期 (${age}ms)，丢弃`);
      return null;
    }
    return { killer: cached.killer, deathMessage: cached.deathMessage, cause: cached.cause };
  }

  /**
   * 从死亡消息的 with 数组条目中提取纯文本。
   *
   * with 条目可能的三种形态：
   * 1. 字符串：直接返回
   * 2. 含 ``text`` 字段的对象（玩家名通常如此）：返回 ``text``
   * 3. 含 ``translate`` 字段的对象（生物名如 ``entity.zombie.name``）：
   *    prismarine-chat 的 ChatMessage.toString() 会按当前 locale 解析；
   *    若 toString 不可用或返回 translate key 本身，再查内置实体名映射兜底。
   */
  private extractMessageText(withEntry: unknown): string {
    if (typeof withEntry === 'string') return withEntry;
    if (!withEntry || typeof withEntry !== 'object') return '';
    const obj = withEntry as {
      text?: unknown;
      translate?: unknown;
      toString?: () => string;
    };
    if (typeof obj.text === 'string' && obj.text) return obj.text;
    // 含 translate 字段（如 { translate: "entity.zombie.name" }），尝试调用
    // ChatMessage.toString() 解析；失败则查内置映射兜底
    if (typeof obj.translate === 'string' && obj.translate) {
      if (typeof obj.toString === 'function') {
        try {
          const resolved = obj.toString();
          if (resolved && resolved !== obj.translate) return resolved;
        } catch {
          // fallthrough to mapping
        }
      }
      return ENTITY_NAME_MAP[obj.translate] || obj.translate;
    }
    // 无 text/translate，尝试 toString() 兜底
    if (typeof obj.toString === 'function') {
      try {
        const resolved = obj.toString();
        if (resolved) return resolved;
      } catch {
        // ignore
      }
    }
    return '';
  }

  private emitSelfDied(killer: string, deathMessage: string, cause: string): void {
    const username = this.username();
    const uuid = this.uuid();
    const killerInfo = killer ? ` killer=${killer}` : '';
    console.log(
      `[bot] 死亡: ${username} (${uuid || 'no uuid'})${killerInfo} cause=${cause || 'unknown'}`
    );
    this.emit('self_died', {
      username,
      uuid,
      timestamp: Date.now(),
      killer,
      death_message: deathMessage,
      cause,
    });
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
    if (this.deathMessageTimer) {
      clearTimeout(this.deathMessageTimer);
      this.deathMessageTimer = null;
    }
    this.pendingDeathMessage = false;
    this.lastDeathMessage = null;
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
