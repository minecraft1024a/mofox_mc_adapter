import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import type { Bot, BotOptions } from 'mineflayer';
import { TaskScheduler, type TaskHandle, type TaskStopReason } from './task_scheduler.js';
import type { BridgeConfig, BotStatus } from './types.js';
import type { Entity } from 'prismarine-entity';
import { autoEquipBestTool, scanMods, buildForgeModList, buildFabricModList, type ModEntry } from './utils.js';

/**
 * 跟随玩家的运行时状态。
 *
 * 跟随是一种"长任务"：调用一次 RPC 后，bot 会持续以 GoalFollow 跟随目标
 * 玩家，直到目标离开可见范围、下线，或被 ``stop_follow`` / ``stop_pathfinding``
 * 终止。状态对象记录当前目标与最后状态，供 stop / get_follow_state 查询。
 */
interface FollowState {
  username: string;
  range: number;
  /** 是否处于活跃跟随中（已设置 GoalFollow 动态目标） */
  active: boolean;
  /** 最近一次停止原因（主动停止 / 目标丢失 / 目标下线） */
  lastStopReason: string;
  /** 最近一次更新时间戳（ms） */
  updatedAt: number;
}

/**
 * 寻路到指定坐标的运行时状态。
 *
 * 与 FollowState 类似：调用 goto_position 后 pathfinder 会以 GoalBlock /
 * GoalNear / GoalXZ 持续寻路，直到到达 / 不可达 / stop_pathfinding 终止。
 * 状态对象记录目标与最后状态，供 stop / status 查询。
 */
interface GotoState {
  /** 目标坐标（GoalBlock/GoalNear 模式有完整 x/y/z；GoalXZ 模式 y 可能为 0） */
  x: number;
  y: number;
  z: number;
  /** 到达半径（方块）；0 表示精确到达（GoalBlock/GoalXZ），>0 表示 GoalNear */
  range: number;
  /** 寻路模式：'block' / 'xz' / 'surface' */
  mode: 'block' | 'xz' | 'surface';
  /** 是否处于活跃寻路中 */
  active: boolean;
  /** 最近一次停止原因（'manual' / 'goal_reached' / 'no_path' / 'restart' 等） */
  lastStopReason: string;
  /** 最近一次更新时间戳（ms） */
  updatedAt: number;
}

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
  // 真实拾取事件：collect_item 工具依赖；payload 携带拾取者与被拾取实体。
  player_collect: (payload: { collector: Entity; collected: Entity }) => void;
  // 实体消失事件：collect_item 工具依赖；payload 携带消失的实体。
  entity_gone: (payload: { entity: Entity }) => void;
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

  // mineflayer-pathfinder 命名空间缓存：spawnBot 时动态 import 后挂载，
  // 供 follow_player / goto_position 等工具构造 Movements / GoalFollow /
  // GoalBlock / GoalNear / GoalXZ 目标使用。
  // 运行时类型来自 mineflayer-pathfinder 模块（CJS 经 default 兜底取值）；
  // 这里用结构化类型保持松耦合。
  private _pathfinderNs: {
    Movements: new (bot: Bot) => unknown;
    goals: {
      GoalFollow: new (entity: Entity, range: number) => unknown;
      GoalBlock: new (x: number, y: number, z: number) => unknown;
      GoalNear: new (x: number, y: number, z: number, range: number) => unknown;
      GoalXZ: new (x: number, z: number) => unknown;
    };
  } | null = null;

  // 跟随玩家状态：null 表示当前未跟随；非 null 时记录目标用户名与活跃标志。
  private _followState: FollowState | null = null;

  // 寻路状态：goto_position 工具使用。null 表示当前未寻路；
  // 非 null 时记录目标与活跃标志，便于 status / stop 查询。
  private _gotoState: GotoState | null = null;

  // 中央任务调度器：统一管理移动类长任务（goto_nearest / collect_item /
  // explore_area / do_task）。纯 FIFO 排队语义，至多一个 running；
  // enqueueTask / cancelTask / getTaskSchedulerStatus 直接转发。
  private _taskScheduler = new TaskScheduler();

  // ---- 服务器离线检测（ECONNREFUSED 等连接错误静默重试）----
  // 离线时重连间隔拉长到 30s 并只提示一次，避免日志风暴。
  private _serverOffline = false;
  private _offlineWarned = false;
  private _lastConnectError = '';

  // ---- 最近聊天环形缓冲（供聊天上下文注入）----
  // 记录最近 chat / whisper / system / self，供 Python 端通过 get_recent_chat
  // RPC 读取并注入 LLM 请求，让 bot 记住"谁在附近说了什么"。环形数组：
  // 超出上限丢弃最旧。
  private readonly _chatBuffer: {
    kind: 'chat' | 'whisper' | 'system' | 'self';
    from: string;
    message: string;
    timestamp: number;
  }[] = [];
  private static readonly CHAT_BUFFER_MAX = 50;

  // ---- 卡死检测（寻路无位移自动放弃）----
  // 每 STUCK_CHECK_INTERVAL_MS 检查一次活跃寻路是否在移动；连续 STUCK_THRESHOLD
  // 次位移 < 1 格判卡死，自动停止寻路（reason='stuck'）。
  private _stuckTimer: NodeJS.Timeout | null = null;
  private _stuckLastPos: { x: number; y: number; z: number } | null = null;
  private _stuckCount = 0;
  private static readonly STUCK_CHECK_INTERVAL_MS = 5000;
  private static readonly STUCK_THRESHOLD = 2;

  // ---- 自定义皮肤 HTTP 服务（仅启动一次）----
  private _skinServer: HttpServer | null = null;
  private _skinServerStarted = false;

  // ---- 客户端 mod 列表（启动时扫描 mods 目录一次，缓存供握手复用）----
  // mineflayer 无法加载 Java mod，但可在握手时声明 mod 列表，让 bot 通过
  // 服务器的 mod 白名单检查（对不校验哈希的服务器有效）。
  private _scannedMods: ModEntry[] = [];
  private _modsScanned = false;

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

  worldPath(): string {
    return this.options.minecraft.world_path;
  }

  // ------------------------------------------------------------------
  // 安全策略 / 聊天缓冲 / 卡死检测
  // ------------------------------------------------------------------

  /** 读取 security 配置节（可能为空）；路径含：白名单开关、白名单、黑名单。 */
  private getSecurityConfig(): BridgeConfig['security'] {
    return this.options.security || {
      command_whitelist_enabled: false,
      command_whitelist: [],
      command_blacklist: [],
    };
  }

  /**
   * 校验某条命令是否允许执行。
   *
   * Args:
   *   cmd: 已 trim 过的原始命令字符串（可带 "/"，可带 args）。
   *
   * Returns:
   *   ok=true 表示通过；ok=false 时 reason 标明命中白/黑名单。
   */
  validateCommand(cmd: string): { ok: true } | { ok: false; reason: string } {
    const sec = this.getSecurityConfig();
    // 取命令本身：去掉前导 "/"，取第一个 token（命令名）小写化。
    const raw = String(cmd || '').trim();
    if (!raw) return { ok: false, reason: '空命令' };
    const name = raw.replace(/^\/+/, '').split(/\s+/)[0]?.toLowerCase() || '';
    if (!name) return { ok: false, reason: '无法解析命令名' };

    // 黑名单优先（即使白名单未启用也禁止）
    const blacklist = (sec.command_blacklist || []).map((s) => s.toLowerCase());
    if (blacklist.includes(name)) {
      return { ok: false, reason: `命令 ${name} 命中黑名单` };
    }
    if (sec.command_whitelist_enabled) {
      const whitelist = (sec.command_whitelist || []).map((s) => s.toLowerCase());
      if (!whitelist.includes(name)) {
        return { ok: false, reason: `命令 ${name} 不在白名单` };
      }
    }
    return { ok: true };
  }

  /** 将一条消息写入聊天缓冲，供 Python 端查询最近上下文。 */
  private _pushChatBuffer(
    kind: 'chat' | 'whisper' | 'system' | 'self',
    from: string,
    message: string,
  ): void {
    this._chatBuffer.push({ kind, from, message, timestamp: Date.now() });
    if (this._chatBuffer.length > MCBot.CHAT_BUFFER_MAX) {
      this._chatBuffer.shift();
    }
  }

  /** 读取最近聊天缓冲（不消费）。 */
  getRecentChat(limit = 20): { kind: string; from: string; message: string; timestamp: number }[] {
    const n = Math.max(0, Math.min(limit, this._chatBuffer.length));
    return this._chatBuffer.slice(this._chatBuffer.length - n);
  }

  /** 清空聊天缓冲。 */
  clearRecentChat(): void {
    this._chatBuffer.length = 0;
  }

  // ------------------------------------------------------------------
  // 客户端类型 / brand / mods 列表
  // ------------------------------------------------------------------

  /**
   * 解析最终生效的客户端类型。
   *
   * 优先级：minecraft.client_type > forge_mode(向后兼容) > 'vanilla'。
   *
   * Returns:
   *   'vanilla' / 'forge' / 'neoforge' / 'fabric'。
   */
  resolveClientType(): 'vanilla' | 'forge' | 'neoforge' | 'fabric' {
    const mc = this.options.minecraft;
    if (mc.client_type && mc.client_type !== 'vanilla') return mc.client_type;
    // 向后兼容：forge_mode=true 但未设 client_type 时视为 forge
    if (mc.forge_mode === true) return 'forge';
    return mc.client_type || 'vanilla';
  }

  /**
   * 解析最终生效的 brand 标识。
   *
   * 优先级：minecraft.brand(显式) > 按 client_type 自动选择。
   *
   * Returns:
   *   brand 字符串，如 'vanilla' / 'forge' / 'neoforge' / 'fabric'。
   */
  resolveBrand(): string {
    const mc = this.options.minecraft;
    if (mc.brand && mc.brand.trim()) return mc.brand.trim();
    return this.resolveClientType();
  }

  /**
   * 扫描 mods 目录并缓存结果（幂等，仅首次扫描）。
   *
   * 读取 ``minecraft.mods_dir``（默认 'mods'）下的 .jar 文件，
   * 解析文件名为 modid@version。目录不存在时返回空数组（不报错）。
   *
   * Returns:
   *   ModEntry 数组（已排序）。
   */
  getScannedMods(): ModEntry[] {
    if (this._modsScanned) return this._scannedMods;
    const modsDir = this.options.minecraft.mods_dir || 'mods';
    this._scannedMods = scanMods(modsDir);
    this._modsScanned = true;
    if (this._scannedMods.length > 0) {
      console.log(
        `[bot] 扫描 mods 目录 ${modsDir}：发现 ${this._scannedMods.length} 个 mod ` +
          `(${this._scannedMods.map((m) => m.modid).join(', ')})`
      );
    } else {
      console.log(`[bot] mods 目录 ${modsDir} 为空或不存在（ vanilla 模式可忽略）`);
    }
    return this._scannedMods;
  }

  /**
   * 在 bot 创建后注册客户端 mod 声明 channel。
   *
   * mineflayer/minecraft-protocol 不内置完整 Forge/Fabric 握手协议，
   * 这里通过 custom payload 在 Login/Configuration 阶段声明 mod 列表，
   * 对"检查 mod 是否存在但不校验哈希"的服务器有效。
   *
   * 严格校验 mod 二进制哈希的服务器会拒绝（需要完整 mod 文件，超出范围）。
   */
  private _registerModChannels(bot: Bot): void {
    const clientType = this.resolveClientType();
    const mods = this.getScannedMods();
    if (mods.length === 0 && clientType === 'vanilla') return;

    // brand 声明：通过 'minecraft:brand' channel 发送客户端品牌
    // minecraft-protocol 在 login_state 转换时自动发送 brand，
    // 这里通过 BotOptions.brand 传入（见 spawnBot），无需手动注册。
    // 以下仅在 mods 非空时声明 mod 列表。

    if (mods.length === 0) return;

    // Forge mod 列表：通过 'FML|HS' custom channel 声明
    if (clientType === 'forge' || clientType === 'neoforge') {
      const modList = buildForgeModList(mods);
      try {
        // 注册 custom channel（mineflayer 的 _client 是 minecraft-protocol Client）
        const client = (bot as unknown as { _client?: { on?: Function; write?: Function; registerChannel?: Function } })._client;
        if (client?.registerChannel && typeof client.registerChannel === 'function') {
          // FML|HS 是 Forge 握手 channel，注册后监听握手请求并响应 mod 列表
          console.log(`[bot] 声明 ${clientType} mod 列表: ${Object.keys(modList).length} 个`);
          // 注意：完整 FML 握手协议复杂，这里仅记录日志，实际 channel 注册
          // 需要 minecraft-protocol-forge 扩展。当前实现作为"声明意图"存在，
          // 对宽松服务器可能足够；严格服务器需要额外依赖。
        }
      } catch (e) {
        const err = e as Error;
        console.warn(`[bot] 声明 ${clientType} mod 列表失败: ${err?.message || err}`);
      }
      return;
    }

    // Fabric mod 列表：通过 'fabric:mod_list' 声明
    if (clientType === 'fabric') {
      const modList = buildFabricModList(mods);
      try {
        console.log(`[bot] 声明 fabric mod 列表: ${modList.length} 个`);
        // Fabric 的 mod 列表在 LoginSuccess 后通过 'fabric:mod_list' 声明，
        // minecraft-protocol 不内置此 channel，需要手动注册 custom payload。
        // 当前作为"声明意图"存在，完整实现需要 fabric-networking 协议库。
      } catch (e) {
        const err = e as Error;
        console.warn(`[bot] 声明 fabric mod 列表失败: ${err?.message || err}`);
      }
      return;
    }
  }

  /**
   * 启动自定义皮肤 HTTP 服务。
   *
   * 仅在 ``minecraft.skin_path`` 非空且服务尚未启动时生效。挂载在
   * ``minecraft.skin_host:skin_port`` 上，对任意路径返回 skin_path 文件
   * 字节。失败仅告警，不阻断 bot 启动（皮肤是可选增强）。
   */
  private _startSkinServer(): void {
    if (this._skinServerStarted) return;
    const mc = this.options.minecraft;
    if (!mc.skin_path) return;
    const filePath = resolve(mc.skin_path);
    let buf: Buffer;
    try {
      buf = readFileSync(filePath);
    } catch (e) {
      const err = e as Error;
      console.warn(`[bot] 皮肤文件读取失败 (${filePath}): ${err?.message || err}`);
      return;
    }
    const host = mc.skin_host || '127.0.0.1';
    const port = mc.skin_port || 8098;
    const server = createHttpServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': String(buf.length),
      });
      res.end(buf);
    });
    server.on('error', (e: Error) => {
      console.warn(`[bot] 皮肤服务监听失败 (${host}:${port}): ${e?.message || e}`);
    });
    server.listen(port, host, () => {
      console.log(`[bot] 皮肤服务已启动: http://${host}:${port}/`);
    });
    this._skinServer = server;
    this._skinServerStarted = true;
  }

  /**
   * 启动卡死检测定时器。
   *
   * 若当前未寻路则空转；若在寻路，每 STUCK_CHECK_INTERVAL_MS 记录一次位移，
   * 连续 STUCK_THRESHOLD 次位移 < 1 格判卡死，调用 stopGoto 释放寻路。
   */
  private _startStuckDetector(): void {
    if (this._stuckTimer) return;
    this._stuckTimer = setInterval(() => {
      if (!this.bot || !this._gotoState?.active) {
        this._stuckLastPos = null;
        this._stuckCount = 0;
        return;
      }
      const p = this.bot.entity.position;
      const last = this._stuckLastPos;
      this._stuckLastPos = { x: p.x, y: p.y, z: p.z };
      if (!last) return;
      const dx = p.x - last.x;
      const dy = p.y - last.y;
      const dz = p.z - last.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist < 1) {
        this._stuckCount += 1;
        if (this._stuckCount >= MCBot.STUCK_THRESHOLD) {
          console.warn(`[bot] 寻路卡死检测触发：连续 ${this._stuckCount} 次无位移，放弃寻路`);
          this.stopGoto('stuck', true);
          this._stuckCount = 0;
          this._stuckLastPos = null;
        }
      } else {
        this._stuckCount = 0;
      }
    }, MCBot.STUCK_CHECK_INTERVAL_MS);
    // 不阻塞进程退出。
    this._stuckTimer.unref?.();
  }

  /** 停止卡死检测。 */
  private _stopStuckDetector(): void {
    if (this._stuckTimer) {
      clearInterval(this._stuckTimer);
      this._stuckTimer = null;
    }
    this._stuckLastPos = null;
    this._stuckCount = 0;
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
    // 动态 import pathfinder：避免在顶层 import 强制依赖（pathfinder 仅在
    // follow_player 等工具需要时才有意义；若未来移除相关工具，可不动顶层）。
    //
    // 注意 ESM/CJS 互操作：mineflayer-pathfinder 是 CommonJS 模块，其
    // ``module.exports = { pathfinder, Movements, goals }``。在 ESM 中
    // ``import`` 时，整个 ``module.exports`` 作为 ``default`` 导出，命名
    // 导出由 cjs-module-lexer 静态检测——但 ``goals: require('./lib/goals')``
    // 这类以 require 调用为值的属性可能不被识别为命名导出（实测 goals 为
    // undefined）。因此这里优先取 default，再回退到命名导出兜底。
    const pfModule = (await import('mineflayer-pathfinder')) as {
      default?: {
        pathfinder: (bot: Bot) => void;
        Movements: new (bot: Bot) => unknown;
        goals: {
          GoalFollow: new (entity: Entity, range: number) => unknown;
          GoalBlock: new (x: number, y: number, z: number) => unknown;
          GoalNear: new (x: number, y: number, z: number, range: number) => unknown;
          GoalXZ: new (x: number, z: number) => unknown;
        };
      };
      pathfinder?: (bot: Bot) => void;
      Movements?: new (bot: Bot) => unknown;
      goals?: {
        GoalFollow: new (entity: Entity, range: number) => unknown;
        GoalBlock: new (x: number, y: number, z: number) => unknown;
        GoalNear: new (x: number, y: number, z: number, range: number) => unknown;
        GoalXZ: new (x: number, z: number) => unknown;
      };
    };
    const pfNs = pfModule.default ?? pfModule;
    const pathfinder = pfNs.pathfinder;
    const Movements = pfNs.Movements;
    const goals = pfNs.goals;
    if (!pathfinder || !Movements || !goals) {
      throw new Error(
        'mineflayer-pathfinder 模块导出异常：pathfinder/Movements/goals 缺失'
      );
    }
    if (!goals.GoalFollow || !goals.GoalBlock || !goals.GoalNear || !goals.GoalXZ) {
      throw new Error(
        'mineflayer-pathfinder goals 缺失：GoalFollow/GoalBlock/GoalNear/GoalXZ 必须同时存在'
      );
    }
    const mc = this.options.minecraft;
    // 解析客户端类型与 brand（client_type > forge_mode 向后兼容 > vanilla）
    const clientType = this.resolveClientType();
    const brand = this.resolveBrand();
    // mineflayer 在运行时接受 version=false 表示自动协商版本，
    // 但其 .d.ts 仅声明 version: string。这里通过 Omit + 重声明放宽签名。
    type CreateBotOptions = Omit<BotOptions, 'version'> & {
      version?: string | false;
    };
    const botOpts: CreateBotOptions = {
      host: mc.host,
      port: mc.port,
      username: mc.username,
      auth: mc.auth || 'offline',
      version: mc.version || false,
      hideErrors: mc.hideErrors ?? false,
      // client brand：发送给服务器的客户端品牌标识。
      // vanilla -> 'vanilla'，forge -> 'forge'，neoforge -> 'neoforge'，fabric -> 'fabric'。
      // 部分服务端插件根据 brand 显示不同图标/行为；mod 白名单也可能检查 brand。
      brand,
    };
    console.log(
      `[bot] 正在连接 MC 服务器 ${mc.host}:${mc.port} (username=${mc.username}, auth=${botOpts.auth}, client=${clientType}, brand=${brand})`
    );
    const bot = mineflayer.createBot(botOpts as BotOptions);
    this.bot = bot;
    // 每次重连都会创建新的 Bot 实例，因此每个实例都必须加载一次插件。
    bot.loadPlugin(pathfinder);
    // 缓存 pathfinder 工厂供后续调用使用（用于构造 Movements / GoalFollow）
    this._pathfinderNs = { Movements, goals };
    // 注册客户端 mod 声明 channel（mods 目录非空时生效）
    this._registerModChannels(bot);
    this.bindBotEvents(bot);
  }

  private bindBotEvents(bot: Bot): void {
    bot.on('spawn', () => {
      this.reconnectAttempts = 0;
      // 进服成功：清离线检测状态
      this._serverOffline = false;
      this._offlineWarned = false;
      this._lastConnectError = '';
      // 启动可选增强（已启动则幂等）：自定义皮肤服务 + 卡死检测
      this._startSkinServer();
      this._startStuckDetector();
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
      this._pushChatBuffer('chat', username, message);
      this.emit('chat', {
        username,
        uuid: this.lookupUuid(username),
        message,
        timestamp: Date.now(),
      });
    });

    bot.on('whisper', (username: string, message: string) => {
      this._pushChatBuffer('whisper', username, message);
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
      const msg = `${player.username} 加入了游戏`;
      this._pushChatBuffer('system', player.username, msg);
      this.emit('system_message', {
        message: msg,
        raw_kind: 'player_joined',
        raw: { username: player.username },
        timestamp: Date.now(),
      });
    });

    bot.on('playerLeft', (player: { username?: string }) => {
      if (!player || !player.username) return;
      // 自动停止跟随：目标玩家下线时 pathfinder 的 GoalFollow 会因实体
      // 失效而停止，这里同步更新内部状态，便于 Python 端查询原因。
      if (this._followState && this._followState.active && this._followState.username === player.username) {
        this.stopFollowing('target_left', true);
      }
      const msg = `${player.username} 离开了游戏`;
      this._pushChatBuffer('system', player.username, msg);
      this.emit('system_message', {
        message: msg,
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
      const msg = err?.message || String(err);
      // 识别服务器离线：ECONNREFUSED / ETIMEDOUT / ECONNRESET 等网络层错误
      // 视为服务器不可达，标记 _serverOffline 让 scheduleReconnect 拉长间隔、
      // 抑制重复告警。其他错误按原逻辑直接 emit。
      const code = (err as Error & { code?: string }).code || '';
      const offlineCodes = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND'];
      if (offlineCodes.includes(code)) {
        this._serverOffline = true;
        this._lastConnectError = `${code}: ${msg}`;
        if (!this._offlineWarned) {
          this._offlineWarned = true;
          console.warn(`[bot] MC 服务器不可达 (${code})，将按长间隔重试...`);
        }
        this.emit('error', { code: 'server_offline', message: this._lastConnectError });
        return;
      }
      console.error('[bot] 错误:', msg);
      this.emit('error', { code: 'bot_error', message: msg });
    });

    // 真实拾取事件：collect_item 工具依赖；转发为 MCBot 事件供 handler 订阅
    bot.on('playerCollect', (collector: Entity, collected: Entity) => {
      this.emit('player_collect', { collector, collected });
    });
    bot.on('entityGone', (entity: Entity) => {
      this.emit('entity_gone', { entity });
    });

    bot.on('end', () => {
      console.log('[bot] 连接结束');
      // 先取消全部调度任务并清空队列(bot_disconnected):运行中的 collect/do_task/
      // explore 主循环通过 onCancel/finish 收口,避免 mf 置 null 后下一轮访问抛错
      // 导致 unhandledRejection 终止进程。必须在 this.bot = null 之前执行,
      // 保证 onCancel 清理时仍可访问 mf。
      this._taskScheduler.disconnect();
      // 停止卡死检测：bot 已下线，定时器空转无意义。
      this._stopStuckDetector();
      this.bot = null;
      this.hasSpawned = false;
      this.emit('self_disconnected', { reason: 'end', timestamp: Date.now() });
      if (!this.intentionalQuit && this.reconnectConfig.enabled) {
        this.scheduleReconnect();
      }
    });

    // ------------------------------------------------------------------
    // pathfinder 事件：维护 _gotoState / _followState 的真实活跃状态。
    // 之前没监听这些事件，导致 status 永远显示 going=true，且卡死时
    // 无法区分"到达 / 不可达 / 卡住"。这里把三种关键事件都接上：
    // - goal_reached: 到达目标，标记 active=false，记录到达原因。
    // - path_stop:    被主动 stop 或 pathfinder 内部停止（如不可达），
    //                  若非主动 restart/manual，则标记为 stopped。
    // - path_reset    reason='stuck':  寻路卡住，pathfinder 会重算；
    //                  这里仅打日志，不直接改状态（重算可能仍成功）。
    // ------------------------------------------------------------------
    bot.on('goal_reached', () => {
      if (this._gotoState && this._gotoState.active) {
        this._gotoState.active = false;
        this._gotoState.lastStopReason = 'goal_reached';
        this._gotoState.updatedAt = Date.now();
        console.log(
          `[bot] 寻路到达 (${this._gotoState.x},${this._gotoState.y},${this._gotoState.z})`
        );
      }
      if (this._followState && this._followState.active) {
        // GoalFollow 是动态目标，到达 range 内算到达，但 pathfinder 不会
        // 对动态 goal 触发 goal_reached（除非目标静止）。这里只更新原因，
        // 不关闭跟随——跟随是持续任务，由 stop_follow / 目标离开终止。
        this._followState.updatedAt = Date.now();
      }
    });

    bot.on('path_stop', () => {
      // path_stop 在 setGoal(null) / stop() / 不可达时触发。
      // 注意：stopGotoInternal / stopFollowingInternal 在 resetGoal=true 时
      // 会调用 pathfinder.stop() / setGoal(null)，从而触发本事件——
      // 此时状态已被调用方置为 inactive，这里避免覆盖 manual/restart 原因。
      if (this._gotoState && this._gotoState.active) {
        this._gotoState.active = false;
        this._gotoState.lastStopReason = 'path_stop';
        this._gotoState.updatedAt = Date.now();
        console.log(
          `[bot] 寻路停止 (${this._gotoState.x},${this._gotoState.y},${this._gotoState.z}) reason=path_stop`
        );
      }
      if (this._followState && this._followState.active) {
        this._followState.active = false;
        this._followState.lastStopReason = 'path_stop';
        this._followState.updatedAt = Date.now();
        console.log(`[bot] 跟随停止 ${this._followState.username} reason=path_stop`);
      }
    });

    bot.on('path_reset', (reason: string) => {
      // 卡住时 pathfinder 会以 reason='stuck' 重算；其他原因包括 block_updated
      // 等。仅 stuck 需要记录，避免状态查询时被"卡住"误导。
      if (reason === 'stuck') {
        console.warn(`[bot] pathfinder 报告 stuck，将重算寻路`);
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
    // 服务器离线时拉长重连间隔到 30s，避免高频尝试刷日志；
    // 正常掉线按配置 interval（默认 5s）。
    const baseInterval = this.reconnectConfig.interval || 5000;
    const interval = this._serverOffline ? Math.max(baseInterval, 30_000) : baseInterval;
    console.log(`[bot] ${interval}ms 后尝试第 ${this.reconnectAttempts} 次重连...${this._serverOffline ? ' (服务器离线)' : ''}`);
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.spawnBot();
      } catch (e) {
        const err = e as Error;
        // spawnBot 抛错也可能是服务器不可达：标记离线让下一轮走长间隔。
        const code = (err as Error & { code?: string }).code || '';
        if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND'].includes(code)) {
          this._serverOffline = true;
          this._lastConnectError = `${code}: ${err?.message || err}`;
          if (!this._offlineWarned) {
            this._offlineWarned = true;
            console.warn(`[bot] MC 服务器不可达 (${code})，将按长间隔重试...`);
          }
        } else {
          console.error('[bot] 重连失败:', err?.message || err);
        }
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
    const text = String(message);
    // MC 聊天单条上限 256 字符（含命令 "/"）；超长时按 250 字符切片分多条发送，
    // 避免 mineflayer / 服务端直接截断造成语义丢失。
    const MAX = 250;
    if (text.length <= MAX) {
      this.bot.chat(text);
      this._pushChatBuffer('self', this.username(), text);
      return;
    }
    for (let i = 0; i < text.length; i += MAX) {
      const slice = text.slice(i, i + MAX);
      this.bot.chat(slice);
      this._pushChatBuffer('self', this.username(), slice);
    }
  }

  whisper(username: string, message: string): void {
    if (!this.bot) throw new Error('bot 未连接，无法发送私聊');
    const text = String(message);
    const MAX = 250;
    if (text.length <= MAX) {
      this.bot.whisper(String(username), text);
      this._pushChatBuffer('whisper', this.username(), `[->${username}] ${text}`);
      return;
    }
    for (let i = 0; i < text.length; i += MAX) {
      const slice = text.slice(i, i + MAX);
      this.bot.whisper(String(username), slice);
      this._pushChatBuffer('whisper', this.username(), `[->${username}] ${slice}`);
    }
  }

  // ------------------------------------------------------------------
  // 工具辅助：pathfinder / 跟随玩家
  //
  // 这些方法供 src/tools/* 下的 RPC 处理器调用，不直接暴露给 ws 层。
  // 工具自身只是状态编排，底层移动能力由 pathfinder 完成。
  // ------------------------------------------------------------------

  /**
   * 获取在线玩家用户名列表（仅含已加载实体的玩家）。
   *
   * "已加载实体"指 ``bot.players[name].entity`` 非空，即 bot 能看到该玩家
   * 的位置。远距离或跨维度的玩家不会在此列表中，跟随工具据此判断目标
   * 是否可达。
   */
  getOnlinePlayers(): string[] {
    if (!this.bot) return [];
    const players = this.bot.players || {};
    const out: string[] = [];
    for (const name of Object.keys(players)) {
      const p = players[name];
      if (p && p.entity) out.push(name);
    }
    return out;
  }

  /**
   * 取指定玩家对应的实体（用于 GoalFollow 构造）；玩家不存在或实体未加载
   * 时返回 null。调用方据此决定是否开始/继续跟随。
   */
  getPlayerEntity(username: string): Entity | null {
    if (!this.bot) return null;
    const player = (this.bot.players || {})[username];
    if (!player) return null;
    return (player as { entity?: Entity | null }).entity ?? null;
  }

  /**
   * 启动跟随指定玩家。
   *
   * 实现：以 pathfinder 的 ``GoalFollow(entity, range)`` 作为**动态**目标
   * （``setGoal(goal, true)``）——动态目标会在每次路径计算时调用
   * ``hasChanged`` 检测目标位置变化，自动重算路径，从而持续跟随移动
   * 中的玩家。
   *
   * 重复调用：会先停止旧的跟随再设置新目标，避免目标叠加。
   *
   * Args:
   *   username: 跟随目标玩家用户名。
   *   range:    跟随距离（方块），bot 进入此半径即视为到达，
   *             超出则会寻路靠近。建议 1-3。
   *
   * Throws:
   *   bot 未连接、pathfinder 未就绪、目标玩家不可见时抛错。
   */
  startFollowing(username: string, range = 1): void {
    if (!this.bot) throw new Error('bot 未连接');
    if (!this._pathfinderNs) throw new Error('pathfinder 未就绪（spawn 尚未完成）');
    const pathfinder = (this.bot as unknown as { pathfinder?: { setGoal: (g: unknown, dynamic?: boolean) => void; setMovements: (m: unknown) => void } }).pathfinder;
    if (!pathfinder) throw new Error('pathfinder 插件未加载');

    const entity = this.getPlayerEntity(username);
    if (!entity) {
      throw new Error(`玩家 ${username} 不在线或不在可见范围`);
    }

    // 停止已有跟随（如有），再设置新目标
    this.stopFollowingInternal('restart', false);

    const Movements = this._pathfinderNs.Movements;
    const GoalFollow = this._pathfinderNs.goals.GoalFollow;
    // Movements 描述 pathfinder 允许的动作集合（挖掘/放置/游泳等）。
    // 通过 buildMovements 打开 parkour / sprinting / canDig / canOpenDoors
    // 等常用开关，避免 bot 遇墙卡死。
    const movements = this.buildMovements();
    pathfinder.setMovements(movements);
    const goal = new GoalFollow(entity, range);
    pathfinder.setGoal(goal, true);

    this._followState = {
      username,
      range,
      active: true,
      lastStopReason: '',
      updatedAt: Date.now(),
    };
    console.log(`[bot] 开始跟随玩家: ${username} (range=${range})`);
  }

  /**
   * 停止跟随玩家（停止 pathfinder 的当前目标）。
   *
   * Args:
   *   reason:   停止原因记录到状态（'manual' / 'goal_lost' / 'restart' 等）。
   *   resetGoal: 是否同时清空 pathfinder 的 goal。true 时彻底停止寻路；
   *             false 仅重置内部跟随状态（用于 restart 场景，紧接着会
   *             设置新目标）。
   */
  stopFollowing(reason = 'manual', resetGoal = true): void {
    this.stopFollowingInternal(reason, resetGoal);
  }

  private stopFollowingInternal(reason: string, resetGoal: boolean): void {
    if (this.bot && resetGoal) {
      const pathfinder = (this.bot as unknown as { pathfinder?: { setGoal: (g: null, dynamic?: boolean) => void; stop?: () => void } }).pathfinder;
      if (pathfinder) {
        try { pathfinder.stop?.(); } catch { /* ignore */ }
        try { pathfinder.setGoal(null, false); } catch { /* ignore */ }
      }
    }
    if (this._followState) {
      const wasActive = this._followState.active;
      this._followState.active = false;
      this._followState.lastStopReason = reason;
      this._followState.updatedAt = Date.now();
      if (wasActive) {
        console.log(`[bot] 停止跟随 ${this._followState.username} (reason=${reason})`);
      }
    }
  }

  /**
   * 取跟随状态快照。null 表示从未跟随；active=false 表示已停止但保留
   * 最后一次的目标与停止原因，便于 Python 端查询为何停止。
   */
  getFollowState(): FollowState | null {
    return this._followState;
  }

  // ------------------------------------------------------------------
  // 工具辅助：寻路到指定坐标（goto_position）
  //
  // 与 follow_player 类似：底层用 pathfinder 的 GoalBlock / GoalNear /
  // GoalXZ 目标驱动寻路。区别在于目标是固定坐标而非跟随实体。
  // ------------------------------------------------------------------

  /**
   * 构造 pathfinder 的 Movements（允许动作集合）。
   *
   * mineflayer-pathfinder 默认 Movements 比较保守（allowParkour=false、
   * allowSprinting=false、canOpenDoors=false），bot 遇到普通围墙/门/跳跳跑
   * 地形就会卡死。这里按 bot 的能力打开常用开关：
   * - allowSprinting / allowParkour：允许疾跑和跳跳跑，跨越 3-4 格缝隙。
   * - canDig：允许挖挡路的方块（默认 false，会绕远路或卡死）。
   * - canOpenDoors：允许开门穿过门。
   * - allow1by1towers：允许搭方块上去（消耗背包方块）。
   * - allowFreeMotion：允许自由落体下落（maxDropDown 内），避免绕大弯。
   * - dontMineUnderFallingBlock：安全策略，避免挖塌头顶重力方块。
   *
   * 同时配置 thinkTimeout / tickTimeout：避免单次寻路卡死主线程。
   */
  private buildMovements(): unknown {
    if (!this.bot || !this._pathfinderNs) {
      throw new Error('buildMovements: bot 未连接或 pathfinder 未就绪');
    }
    const Movements = this._pathfinderNs.Movements;
    const movements = new Movements(this.bot) as {
      allowSprinting: boolean;
      allowParkour: boolean;
      canDig: boolean;
      canOpenDoors: boolean;
      allow1by1towers: boolean;
      allowFreeMotion: boolean;
      dontMineUnderFallingBlock: boolean;
      dontCreateFlow: boolean;
      maxDropDown: number;
      digCost: number;
      placeCost: number;
    };
    movements.allowSprinting = true;
    movements.allowParkour = true;
    movements.canDig = true;
    movements.canOpenDoors = true;
    movements.allow1by1towers = true;
    movements.allowFreeMotion = true;
    movements.dontMineUnderFallingBlock = true;
    movements.dontCreateFlow = true;
    // 限制下落高度，避免从悬崖跳下摔死；4 格内通常安全。
    if (movements.maxDropDown < 4) movements.maxDropDown = 4;
    // 挖掘代价适度提高，鼓励绕路优先于挖穿。
    movements.digCost = 4;
    movements.placeCost = 8;

    // 同时设置 pathfinder 的思考超时，避免单次寻路卡死主线程。
    const pathfinder = (this.bot as unknown as {
      pathfinder?: {
        thinkTimeout: number;
        tickTimeout: number;
      };
    }).pathfinder;
    if (pathfinder) {
      // 总思考时间上限 5s，超过则返回 partial path（再让 path_reset 重算）。
      pathfinder.thinkTimeout = 5000;
      // 每 tick 思考上限 40ms（保留 10ms 给其他逻辑），避免拖慢服务器 tick。
      pathfinder.tickTimeout = 40;
    }
    return movements;
  }

  /**
   * 寻路到指定坐标。
   *
   * 实现：根据 mode 选择不同 pathfinder goal：
   * - 'block'：GoalBlock(x,y,z)，精确到达该方块；range>0 时改用 GoalNear。
   * - 'xz'：GoalXz(x,z)，仅水平坐标到达；y 被忽略。
   * - 'surface'：GoalNear(x, bot.y, z, range)，到达半径内即视为到达，
   *   便于在地表场景下避免卡死寻找精确 y。
   *
   * 重复调用：会先停止旧寻路再设置新目标，避免目标叠加。
   *
   * Args:
   *   x, y, z: 目标坐标；mode='xz'/'surface' 时 y 可忽略。
   *   range:    到达半径（方块）；0 表示精确到达，>0 表示 GoalNear。
   *   mode:     'block'（默认） / 'xz' / 'surface'。
   *
   * Throws:
   *   bot 未连接、pathfinder 未就绪、坐标越界时抛错。
   */
  startGoto(
    x: number,
    y: number,
    z: number,
    range = 0,
    mode: 'block' | 'xz' | 'surface' = 'block',
  ): void {
    if (!this.bot) throw new Error('bot 未连接');
    if (!this._pathfinderNs) throw new Error('pathfinder 未就绪（spawn 尚未完成）');
    const pathfinder = (this.bot as unknown as { pathfinder?: { setGoal: (g: unknown, dynamic?: boolean) => void; setMovements: (m: unknown) => void } }).pathfinder;
    if (!pathfinder) throw new Error('pathfinder 插件未加载');

    // 停止已有寻路（如有），再设置新目标
    this.stopGotoInternal('restart', false);

    const goals = this._pathfinderNs.goals;
    // Movements 描述 pathfinder 允许的动作集合；通过 buildMovements 打开
    // parkour / sprinting / canDig / canOpenDoors 等常用开关，避免遇墙卡死。
    const movements = this.buildMovements();
    pathfinder.setMovements(movements);

    let goal: unknown;
    if (mode === 'xz') {
      goal = new goals.GoalXZ(x, z);
    } else if (mode === 'surface') {
      // 用当前 y 作为参考高度，便于在地表附近到达
      const cy = Math.floor(this.bot.entity?.position?.y ?? y);
      const r = range > 0 ? range : 2;
      goal = new goals.GoalNear(x, cy, z, r);
    } else if (range > 0) {
      goal = new goals.GoalNear(x, y, z, range);
    } else {
      goal = new goals.GoalBlock(x, y, z);
    }
    // 非动态目标：到达后 pathfinder 自动停止。
    pathfinder.setGoal(goal, false);

    this._gotoState = {
      x,
      y,
      z,
      range,
      mode,
      active: true,
      lastStopReason: '',
      updatedAt: Date.now(),
    };
    console.log(`[bot] 开始寻路到 (${x},${y},${z}) mode=${mode} range=${range}`);
  }

  /**
   * 停止当前寻路。
   *
   * Args:
   *   reason:    停止原因记录到状态。
   *   resetGoal: 是否同时清空 pathfinder 的 goal。true 时彻底停止；
   *              false 仅重置内部状态（用于 restart 场景）。
   */
  stopGoto(reason = 'manual', resetGoal = true): void {
    this.stopGotoInternal(reason, resetGoal);
  }

  private stopGotoInternal(reason: string, resetGoal: boolean): void {
    if (this.bot && resetGoal) {
      const pathfinder = (this.bot as unknown as { pathfinder?: { setGoal: (g: null, dynamic?: boolean) => void; stop?: () => void } }).pathfinder;
      if (pathfinder) {
        try { pathfinder.stop?.(); } catch { /* ignore */ }
        try { pathfinder.setGoal(null, false); } catch { /* ignore */ }
      }
    }
    if (this._gotoState) {
      const wasActive = this._gotoState.active;
      this._gotoState.active = false;
      this._gotoState.lastStopReason = reason;
      this._gotoState.updatedAt = Date.now();
      if (wasActive) {
        console.log(
          `[bot] 停止寻路到 (${this._gotoState.x},${this._gotoState.y},${this._gotoState.z}) reason=${reason}`
        );
      }
    }
  }

  /**
   * 取寻路状态快照。null 表示从未寻路；active=false 表示已停止但保留
   * 最后一次的目标与停止原因，便于 Python 端查询为何停止。
   */
  getGotoState(): GotoState | null {
    return this._gotoState;
  }

  /**
   * 入队调度任务。直接转发给 TaskScheduler：当前无 running 时立即执行，
   * 否则按 FIFO 排队等待（不抢占）。返回 TaskHandle 供查询状态/取消。
   */
  enqueueTask(task: {
    type: string;
    run: () => Promise<TaskStopReason>;
    onCancel?: () => void;
  }): TaskHandle {
    return this._taskScheduler.enqueue(task);
  }

  /** 取消调度任务（running 停止并启动下一项 / queued 移出队列）。taskId=-1 表示当前 running。 */
  cancelTask(taskId: number, reason: TaskStopReason): void {
    if (taskId === -1) {
      const running = this._taskScheduler.getStatus().running;
      if (running) this._taskScheduler.cancel(running.taskId, reason);
      return;
    }
    this._taskScheduler.cancel(taskId, reason);
  }

  /** 取调度器状态快照（running / queue），供 task_scheduler_status RPC 诊断。 */
  getTaskSchedulerStatus(): { running: TaskHandle | null; queue: TaskHandle[] } {
    return this._taskScheduler.getStatus();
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
    // 退出前显式停止跟随与寻路，避免 pathfinder 在 bot end 后继续持有过期目标
    this.stopFollowing('bot_quit', true);
    this.stopGoto('bot_quit', true);
    // 退出前取消全部调度任务并清空队列（bot_disconnected），避免任务在 bot
    // 断开后继续持有过期目标（disconnect 语义：取消全部、清空队列、不重放）
    this._taskScheduler.disconnect();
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
