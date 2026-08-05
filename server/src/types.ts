/**
 * Bridge 协议类型定义。
 *
 * 协议基于 JSON 文本帧，由 Bridge（Node.js + mineflayer）与 Python 适配器之间交换。
 * 入站（Python -> Bridge）与出站（Bridge -> Python）消息共用本文件中的类型。
 */

/** Bridge -> Python 出站消息。 */
export type BridgeOutgoing =
  | SelfConnectedPayload
  | SelfDisconnectedPayload
  | SelfDiedPayload
  | SelfRespawnedPayload
  | ChatPayload
  | WhisperPayload
  | SystemMessagePayload
  | ErrorPayload
  | RpcResponsePayload;

/** Python -> Bridge 入站消息。 */
export type BridgeIncoming =
  | SendChatPayload
  | RpcRequestPayload;

/** Bot 成功加入游戏（spawn 事件）。 */
export interface SelfConnectedPayload {
  type: 'self_connected';
  username: string;
  uuid: string;
  host: string;
  port: number;
  timestamp: number;
}

/** Bot 断开（end 事件）。 */
export interface SelfDisconnectedPayload {
  type: 'self_disconnected';
  reason: string;
  timestamp: number;
}

/** Bot 死亡（mineflayer death 事件）。bot 仍连接在服务器，只是处于死亡状态。 */
export interface SelfDiedPayload {
  type: 'self_died';
  username: string;
  uuid: string;
  timestamp: number;
  /** 击杀者名称（玩家/生物击杀时），环境死亡（摔落/岩浆等）为空字符串 */
  killer?: string;
  /** MC 服务器原始死亡消息文本（如 "MoFox_Bot was slain by Zombie"） */
  death_message?: string;
  /** 死亡原因 translate key（如 "death.attack.player" / "death.attack.fall"） */
  cause?: string;
}

/** Bot 死亡后重生（spawn 事件在 hasSpawned=true 时触发）。 */
export interface SelfRespawnedPayload {
  type: 'self_respawned';
  username: string;
  uuid: string;
  timestamp: number;
}

/** 玩家公共聊天。 */
export interface ChatPayload {
  type: 'chat';
  username: string;
  uuid: string;
  message: string;
  timestamp: number;
}

/** 玩家私聊（whisper）给 Bot。 */
export interface WhisperPayload {
  type: 'whisper';
  from: string;
  to: string;
  uuid: string;
  message: string;
  timestamp: number;
}

/** 系统消息（玩家加入/离开等）。 */
export interface SystemMessagePayload {
  type: 'system_message';
  message: string;
  raw_kind?: string;
  raw?: Record<string, unknown>;
  timestamp: number;
}

/** Bridge 级错误。 */
export interface ErrorPayload {
  type: 'error';
  code: string;
  message: string;
  timestamp?: number;
  loggedIn?: boolean;
}

/** RPC 响应。 */
export interface RpcResponsePayload {
  type: 'rpc_response';
  id: string;
  success: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

/** Python 下发：发送公共聊天。 */
export interface SendChatPayload {
  type: 'send_chat';
  message: string;
}

/** Python 下发：调用 Bridge 暴露的 RPC 方法（为未来工具调用预留）。 */
export interface RpcRequestPayload {
  type: 'rpc';
  id: string;
  method: string;
  args?: Record<string, unknown>;
}

/** MCBot 对外暴露的状态快照。 */
export interface BotStatus {
  online: boolean;
  username: string;
  host: string;
  port: number;
  uuid?: string;
  health?: number | null;
  food?: number | null;
  saturation?: number | null;
  level?: number | null;
  position?: { x: number; y: number; z: number } | null;
  dimension?: unknown;
  game_mode?: string | null;
}

/** 配置文件结构。 */
export interface BridgeConfig {
  minecraft: {
    host: string;
    port: number;
    username: string;
    auth: 'offline' | 'microsoft';
    version: string | false;
    hideErrors: boolean;
    /** 可选的服务端主世界目录，用于只读获取原版结构 NBT。 */
    world_path: string;
    /** 可选的自定义皮肤 PNG 路径（离线模式生效，其他玩家可见需同网段访问） */
    skin_path?: string;
    /** 皮肤服务监听地址（默认 127.0.0.1） */
    skin_host?: string;
    /** 皮肤服务端口（默认 8098） */
    skin_port?: number;
    /**
     * 客户端类型（默认 'vanilla'）：
     * - 'vanilla'：原版客户端，仅发送 vanilla brand。
     * - 'forge'：模拟 Forge 客户端，发送 'forge' brand + 注入 FML|HS 握手标记。
     * - 'neoforge'：模拟 NeoForge 客户端，发送 'neoforge' brand。
     * - 'fabric'：模拟 Fabric 客户端，发送 'fabric' brand。
     *
     * 注意：mineflayer/minecraft-protocol 不内置完整 mod 握手协议，本字段
     * 主要影响 client brand 标识与 mods 列表声明。对"不强制 mod 列表校验"
     * 的服务器有效；严格校验 mod 指纹的服务器仍会拒绝。
     */
    client_type?: 'vanilla' | 'forge' | 'neoforge' | 'fabric';
    /**
     * Forge 兼容模式（已废弃，优先用 client_type）：
     * 开启后注入 \0FML3 标记尝试通过 Forge 服务器的客户端 mod 校验。
     * 为向后兼容，client_type 未设置时 forge_mode=true 等价于 client_type='forge'。
     */
    forge_mode?: boolean;
    /**
     * 客户端 brand 标识（默认随 client_type 自动选择）：
     * - vanilla  -> 'vanilla'
     * - forge    -> 'forge'
     * - neoforge -> 'neoforge'
     * - fabric   -> 'fabric'
     * 显式设置则覆盖自动值。部分服务端插件会根据 brand 显示不同图标/行为。
     */
    brand?: string;
    /**
     * mods 目录路径（默认 'mods'，相对于 bridge 工作目录）：
     * 启动时扫描该目录下的 .jar 文件，提取文件名作为 mod 列表，
     * 在登录握手阶段通过 custom payload 声明给服务端。
     *
     * 用户可手动把 mod jar 放进该目录，bot 会自动识别并声明。
     * 注意：仅声明 mod 存在，不实际加载 mod 功能（mineflayer 无法加载 Java mod）。
     */
    mods_dir?: string;
  };
  bridge: {
    host: string;
    port: number;
    secret: string;
    path: string;
  };
  reconnect: {
    enabled: boolean;
    interval: number;
    max_attempts: number;
  };
  security: {
    /** run_command 白名单开关：true 时仅允许 command_whitelist 中的命令前缀 */
    command_whitelist_enabled: boolean;
    /** 允许的命令前缀列表（不含 '/'），如 ['tp','give','gamemode','time','weather'] */
    command_whitelist: string[];
    /** 危险命令前缀黑名单：即使白名单关闭也拒绝（如 ban/kill/op/deop） */
    command_blacklist: string[];
  };
}
