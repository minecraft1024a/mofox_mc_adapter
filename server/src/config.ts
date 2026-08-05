import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BridgeConfig } from './types.js';

const DEFAULT_CONFIG: BridgeConfig = {
  minecraft: {
    host: 'localhost',
    port: 25565,
    username: 'MoFox_Bot',
    auth: 'offline',
    version: false,
    hideErrors: false,
    world_path: '',
    skin_path: '',
    skin_host: '127.0.0.1',
    skin_port: 8098,
    client_type: 'vanilla',
    forge_mode: false,
    brand: '',
    mods_dir: 'mods',
  },
  bridge: {
    host: '127.0.0.1',
    port: 8097,
    secret: '',
    path: '/mc',
  },
  reconnect: {
    enabled: true,
    interval: 5000,
    max_attempts: 0,
  },
  security: {
    command_whitelist_enabled: false,
    command_whitelist: [],
    command_blacklist: ['ban', 'ban-ip', 'kick', 'op', 'deop', 'stop', 'kill', 'pardon', 'pardon-ip'],
  },
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepMerge<T>(target: T, source: unknown): T {
  if (Array.isArray(target) && Array.isArray(source)) {
    return source as unknown as T;
  }
  if (isObject(target) && isObject(source)) {
    const out: Record<string, unknown> = { ...target };
    for (const key of Object.keys(source)) {
      out[key] = deepMerge((target as Record<string, unknown>)[key], source[key]);
    }
    return out as unknown as T;
  }
  return source === undefined ? target : (source as T);
}

function setPath(obj: Record<string, unknown>, path: string[], value: unknown): void {
  let cur = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const seg = path[i];
    if (!isObject(cur[seg])) cur[seg] = {};
    cur = cur[seg] as Record<string, unknown>;
  }
  cur[path[path.length - 1]] = value;
}

function readEnvOverrides(): Partial<BridgeConfig> {
  const env = process.env;
  const overrides: Record<string, unknown> = {};
  if (env.MC_HOST) setPath(overrides, ['minecraft', 'host'], env.MC_HOST);
  if (env.MC_PORT) setPath(overrides, ['minecraft', 'port'], Number(env.MC_PORT));
  if (env.MC_USERNAME) setPath(overrides, ['minecraft', 'username'], env.MC_USERNAME);
  if (env.MC_AUTH) {
    const auth = env.MC_AUTH as 'offline' | 'microsoft';
    setPath(overrides, ['minecraft', 'auth'], auth);
  }
  if (env.MC_VERSION) {
    const v = env.MC_VERSION;
    setPath(overrides, ['minecraft', 'version'], /^\d+(\.\d+)+$/.test(v) ? v : false);
  }
  if (env.MC_WORLD_PATH) setPath(overrides, ['minecraft', 'world_path'], env.MC_WORLD_PATH);
  if (env.MC_CLIENT_TYPE) {
    const ct = env.MC_CLIENT_TYPE as 'vanilla' | 'forge' | 'neoforge' | 'fabric';
    setPath(overrides, ['minecraft', 'client_type'], ct);
  }
  if (env.MC_BRAND) setPath(overrides, ['minecraft', 'brand'], env.MC_BRAND);
  if (env.MC_MODS_DIR) setPath(overrides, ['minecraft', 'mods_dir'], env.MC_MODS_DIR);
  if (env.MC_FORGE_MODE) {
    setPath(overrides, ['minecraft', 'forge_mode'], env.MC_FORGE_MODE === 'true' || env.MC_FORGE_MODE === '1');
  }
  if (env.MC_SKIN_PATH) setPath(overrides, ['minecraft', 'skin_path'], env.MC_SKIN_PATH);
  if (env.MC_BRIDGE_HOST) setPath(overrides, ['bridge', 'host'], env.MC_BRIDGE_HOST);
  if (env.MC_BRIDGE_PORT) setPath(overrides, ['bridge', 'port'], Number(env.MC_BRIDGE_PORT));
  if (env.MC_BRIDGE_SECRET) setPath(overrides, ['bridge', 'secret'], env.MC_BRIDGE_SECRET);
  if (env.MC_RECONNECT_INTERVAL) setPath(overrides, ['reconnect', 'interval'], Number(env.MC_RECONNECT_INTERVAL));
  if (env.MC_RECONNECT_MAX_ATTEMPTS) setPath(overrides, ['reconnect', 'max_attempts'], Number(env.MC_RECONNECT_MAX_ATTEMPTS));
  return overrides as Partial<BridgeConfig>;
}

export function readConfig(configPath?: string): BridgeConfig {
  const path = resolve(configPath || process.env.MC_BRIDGE_CONFIG || './config.json');
  let fileData: Partial<BridgeConfig> | Record<string, unknown> = {};
  try {
    const raw = readFileSync(path, 'utf-8');
    fileData = JSON.parse(raw);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code !== 'ENOENT') {
      console.warn(`[bridge] 配置文件 ${path} 读取失败，使用默认值: ${err.message}`);
    } else {
      console.warn(`[bridge] 未找到配置文件 ${path}，使用默认值（可参考 config.example.json）`);
    }
  }
  return deepMerge(DEFAULT_CONFIG, deepMerge(fileData, readEnvOverrides()));
}
