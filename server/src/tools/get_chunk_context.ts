/**
 * get_chunk_context：汇总 bot 当前区块的客户端数据与服务端结构 NBT。
 *
 * 方块、实体和生物群系来自 mineflayer 客户端；若配置了服务端世界目录，
 * 原版结构 ID、起始区块和包围盒则从 Anvil structures 标签只读获取。
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { simplify, type NBT } from 'prismarine-nbt';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

interface AnvilReader {
  loadRaw(x: number, z: number): Promise<NBT | null>;
  close(): Promise<unknown>;
}

interface AnvilProvider {
  Anvil(version: string): new (path: string) => AnvilReader;
}

interface ChunkStructures {
  starts: Record<string, Record<string, unknown>>;
  references: Record<string, unknown[]>;
}

interface StructureInstance {
  id: string;
  family_id: string;
  start_chunk: { x: number; z: number };
  bounding_box?: {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
  };
  templates?: string[];
  distance_blocks: number;
}

interface StructureContext {
  available: boolean;
  exact: boolean;
  source: 'server_anvil';
  reason?: string;
  scan_radius_chunks?: number;
  intersecting: StructureInstance[];
  starts_here: StructureInstance[];
  nearby: StructureInstance[];
}

interface BlockInfo {
  name: string;
  displayName: string;
  position: { x: number; y: number; z: number };
  distance: number;
}

interface ChunkScan {
  scannedAt: number;
  minY: number;
  maxY: number;
  blockCounts: Map<string, number>;
  displayNames: Map<string, string>;
  nearestNotable: Map<string, BlockInfo>;
  biomes: Set<string>;
}

const chunkCache = new Map<string, { expiresAt: number; scan: ChunkScan }>();
const structureCache = new Map<string, { expiresAt: number; context: StructureContext }>();
const require = createRequire(import.meta.url);
const anvilProvider = require('prismarine-provider-anvil') as AnvilProvider;
const AIR_BLOCKS = new Set(['air', 'cave_air', 'void_air']);
const ALWAYS_NOTABLE = new Set([
  'crafting_table',
  'chest',
  'trapped_chest',
  'barrel',
  'furnace',
  'blast_furnace',
  'smoker',
  'spawner',
  'water',
  'lava',
]);

export const getChunkContextHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('get_chunk_context: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b?.entity?.position) throw new Error('get_chunk_context: bot 位置未知');

  const position = b.entity.position;
  const blockX = Math.floor(position.x);
  const blockY = Math.floor(position.y);
  const blockZ = Math.floor(position.z);
  const chunkX = Math.floor(blockX / 16);
  const chunkZ = Math.floor(blockZ / 16);
  const dimension = String((b.game as unknown as { dimension?: string }).dimension ?? 'unknown');
  const cacheTtlMs = clampNumber(args?.cache_ttl_ms, 2000, 0, 30000);
  const maxBlockTypes = clampNumber(args?.max_block_types, 24, 1, 64);
  const maxNotableBlocks = clampNumber(args?.max_notable_blocks, 24, 1, 64);
  const structureRadius = clampNumber(args?.structure_radius, 4, 1, 8);
  const cacheKey = `${dimension}:${chunkX}:${chunkZ}`;

  const cached = chunkCache.get(cacheKey);
  let scan: ChunkScan;
  if (cached && cached.expiresAt > Date.now()) {
    scan = cached.scan;
  } else {
    scan = scanChunk(b, chunkX, chunkZ, position);
    chunkCache.set(cacheKey, { expiresAt: Date.now() + cacheTtlMs, scan });
  }

  const blockSummary = Array.from(scan.blockCounts.entries())
    .map(([name, count]) => ({
      name,
      displayName: scan.displayNames.get(name) ?? name,
      count,
    }))
    .sort((left, right) => right.count - left.count)
    .slice(0, maxBlockTypes);
  const notableBlocks = Array.from(scan.nearestNotable.values())
    .sort((left, right) => left.distance - right.distance)
    .slice(0, maxNotableBlocks);
  const structures = await collectStructureContext(
    bot.worldPath(),
    b.version,
    dimension,
    chunkX,
    chunkZ,
    position,
    structureRadius,
    cacheTtlMs,
  );

  return {
    position: { x: position.x, y: position.y, z: position.z },
    block_position: { x: blockX, y: blockY, z: blockZ },
    dimension,
    chunk: {
      x: chunkX,
      z: chunkZ,
      bounds: {
        min_x: chunkX * 16,
        max_x: chunkX * 16 + 15,
        min_z: chunkZ * 16,
        max_z: chunkZ * 16 + 15,
        min_y: scan.minY,
        max_y: scan.maxY,
      },
    },
    biomes: Array.from(scan.biomes).sort(),
    block_summary: blockSummary,
    notable_blocks: notableBlocks,
    observed_features: inferObservedFeatures(scan.blockCounts),
    entities: collectChunkEntities(b, chunkX, chunkZ, b.entity.id),
    scan: {
      scanned_at: scan.scannedAt,
      cache_ttl_ms: cacheTtlMs,
    },
    structures,
    structure_registry: {
      available: structures.available,
      exact: structures.exact,
      source: structures.source,
      reason: structures.reason,
    },
  };
};

async function collectStructureContext(
  worldPath: string,
  version: string,
  dimension: string,
  chunkX: number,
  chunkZ: number,
  position: Vec3,
  radius: number,
  cacheTtlMs: number,
): Promise<StructureContext> {
  if (!worldPath.trim()) {
    return unavailableStructures('未配置 minecraft.world_path，无法读取服务端结构 NBT。');
  }

  const regionPath = dimensionRegionPath(worldPath, dimension);
  if (!regionPath) {
    return unavailableStructures(`不支持维度 ${dimension} 的 Anvil 目录映射。`);
  }
  if (!existsSync(regionPath)) {
    return unavailableStructures(`维度 region 目录不存在: ${regionPath}`);
  }

  const cacheKey = `${regionPath}:${version}:${chunkX}:${chunkZ}:${radius}`;
  const cached = structureCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.context;

  const Anvil = anvilProvider.Anvil(version);
  const anvil = new Anvil(regionPath);
  try {
    const chunks = new Map<string, ChunkStructures>();
    const loadStructures = async (x: number, z: number): Promise<ChunkStructures> => {
      const key = `${x}:${z}`;
      const loaded = chunks.get(key);
      if (loaded) return loaded;
      const result = await readChunkStructures(anvil, regionPath, x, z);
      chunks.set(key, result);
      return result;
    };

    const current = await loadStructures(chunkX, chunkZ);
    const startsHere = Object.entries(current.starts)
      .map(([id, start]) => structureInstance(id, start, chunkX, chunkZ, position))
      .filter((value): value is StructureInstance => value !== null);
    const intersecting: StructureInstance[] = [];

    for (const [referenceId, packedPositions] of Object.entries(current.references)) {
      for (const packedPosition of packedPositions) {
        const startChunk = decodeChunkPosition(packedPosition);
        if (!startChunk) continue;
        const referenced = await loadStructures(startChunk.x, startChunk.z);
        const start = referenced.starts[referenceId];
        const instance = structureInstance(
          referenceId,
          start ?? {},
          startChunk.x,
          startChunk.z,
          position,
        );
        if (instance) intersecting.push(instance);
      }
    }

    const nearby: StructureInstance[] = [];
    for (let x = chunkX - radius; x <= chunkX + radius; x++) {
      for (let z = chunkZ - radius; z <= chunkZ + radius; z++) {
        if (x === chunkX && z === chunkZ) continue;
        const candidate = await loadStructures(x, z);
        for (const [id, start] of Object.entries(candidate.starts)) {
          const instance = structureInstance(id, start, x, z, position);
          if (instance) nearby.push(instance);
        }
      }
    }

    const context: StructureContext = {
      available: true,
      exact: true,
      source: 'server_anvil',
      scan_radius_chunks: radius,
      intersecting: uniqueStructures(intersecting),
      starts_here: uniqueStructures(startsHere),
      nearby: uniqueStructures(nearby).sort(
        (left, right) => left.distance_blocks - right.distance_blocks,
      ),
    };
    structureCache.set(cacheKey, { expiresAt: Date.now() + cacheTtlMs, context });
    return context;
  } catch (error) {
    return unavailableStructures(`读取服务端结构 NBT 失败: ${errorMessage(error)}`);
  } finally {
    await anvil.close().catch(() => undefined);
  }
}

async function readChunkStructures(
  anvil: AnvilReader,
  regionPath: string,
  chunkX: number,
  chunkZ: number,
): Promise<ChunkStructures> {
  if (!existsSync(regionFilePath(regionPath, chunkX, chunkZ))) {
    return { starts: {}, references: {} };
  }
  const raw = await anvil.loadRaw(chunkX, chunkZ);
  if (!raw) return { starts: {}, references: {} };
  const root = asRecord(simplify(raw));
  const structures = asRecord(root.structures);
  const rawStarts = asRecord(structures.starts);
  const rawReferences = asRecord(structures.References);
  const starts: Record<string, Record<string, unknown>> = {};
  const references: Record<string, unknown[]> = {};

  for (const [id, value] of Object.entries(rawStarts)) {
    const start = asRecord(value);
    if (Object.keys(start).length > 0 && start.id !== 'INVALID') starts[id] = start;
  }
  for (const [id, value] of Object.entries(rawReferences)) {
    if (Array.isArray(value) && value.length > 0) references[id] = value;
  }
  return { starts, references };
}

function structureInstance(
  fallbackId: string,
  start: Record<string, unknown>,
  chunkX: number,
  chunkZ: number,
  position: Vec3,
): StructureInstance | null {
  const id = typeof start.id === 'string' ? start.id : fallbackId;
  if (!id || id === 'INVALID') return null;
  const boxes: number[][] = [];
  const rootBox = boundingBoxValues(start.BB);
  if (rootBox) boxes.push(rootBox);
  const templates = new Set<string>();
  if (Array.isArray(start.Children)) {
    for (const childValue of start.Children) {
      const child = asRecord(childValue);
      const childBox = boundingBoxValues(child.BB);
      if (childBox) boxes.push(childBox);
      if (typeof child.Template === 'string') templates.add(child.Template);
    }
  }

  const boundingBox = mergeBoundingBoxes(boxes);
  const distance = boundingBox
    ? distanceToBounds(position, boundingBox)
    : distanceToChunk(position, chunkX, chunkZ);
  return {
    id,
    family_id: structureFamilyId(id),
    start_chunk: { x: chunkX, z: chunkZ },
    ...(boundingBox ? { bounding_box: boundingBox } : {}),
    ...(templates.size > 0 ? { templates: Array.from(templates).sort() } : {}),
    distance_blocks: Math.round(distance * 100) / 100,
  };
}

function decodeChunkPosition(value: unknown): { x: number; z: number } | null {
  let packed: bigint;
  try {
    packed = typeof value === 'bigint' ? value : BigInt(String(value));
  } catch {
    return null;
  }
  const unsigned = BigInt.asUintN(64, packed);
  return {
    x: Number(BigInt.asIntN(32, unsigned & 0xffff_ffffn)),
    z: Number(BigInt.asIntN(32, unsigned >> 32n)),
  };
}

function boundingBoxValues(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== 6) return null;
  const values = value.map(Number);
  return values.every(Number.isFinite) ? values : null;
}

function mergeBoundingBoxes(boxes: number[][]): StructureInstance['bounding_box'] | undefined {
  if (boxes.length === 0) return undefined;
  return {
    min: {
      x: Math.min(...boxes.map((box) => box[0])),
      y: Math.min(...boxes.map((box) => box[1])),
      z: Math.min(...boxes.map((box) => box[2])),
    },
    max: {
      x: Math.max(...boxes.map((box) => box[3])),
      y: Math.max(...boxes.map((box) => box[4])),
      z: Math.max(...boxes.map((box) => box[5])),
    },
  };
}

function distanceToBounds(
  position: Vec3,
  bounds: NonNullable<StructureInstance['bounding_box']>,
): number {
  const dx = Math.max(bounds.min.x - position.x, 0, position.x - bounds.max.x);
  const dy = Math.max(bounds.min.y - position.y, 0, position.y - bounds.max.y);
  const dz = Math.max(bounds.min.z - position.z, 0, position.z - bounds.max.z);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function distanceToChunk(position: Vec3, chunkX: number, chunkZ: number): number {
  const minX = chunkX * 16;
  const minZ = chunkZ * 16;
  const dx = Math.max(minX - position.x, 0, position.x - (minX + 15));
  const dz = Math.max(minZ - position.z, 0, position.z - (minZ + 15));
  return Math.sqrt(dx * dx + dz * dz);
}

function structureFamilyId(id: string): string {
  const families = [
    'minecraft:village',
    'minecraft:ruined_portal',
    'minecraft:ocean_ruin',
    'minecraft:mineshaft',
    'minecraft:shipwreck',
  ];
  return families.find((family) => id === family || id.startsWith(`${family}_`)) ?? id;
}

function uniqueStructures(values: StructureInstance[]): StructureInstance[] {
  const unique = new Map<string, StructureInstance>();
  for (const value of values) {
    unique.set(`${value.id}:${value.start_chunk.x}:${value.start_chunk.z}`, value);
  }
  return Array.from(unique.values());
}

function dimensionRegionPath(worldPath: string, dimension: string): string | null {
  const root = resolve(worldPath);
  const normalized = dimension.toLowerCase().replace('minecraft:', '');
  if (normalized === 'overworld') return join(root, 'region');
  if (normalized === 'the_nether' || normalized === 'nether') return join(root, 'DIM-1', 'region');
  if (normalized === 'the_end' || normalized === 'end') return join(root, 'DIM1', 'region');
  return null;
}

function regionFilePath(regionPath: string, chunkX: number, chunkZ: number): string {
  return join(regionPath, `r.${Math.floor(chunkX / 32)}.${Math.floor(chunkZ / 32)}.mca`);
}

function unavailableStructures(reason: string): StructureContext {
  return {
    available: false,
    exact: false,
    source: 'server_anvil',
    reason,
    intersecting: [],
    starts_here: [],
    nearby: [],
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function scanChunk(b: Bot, chunkX: number, chunkZ: number, center: Vec3): ChunkScan {
  const game = b.game as unknown as { minY?: number; height?: number };
  const minY = Number.isFinite(game.minY) ? Number(game.minY) : -64;
  const height = Number.isFinite(game.height) ? Number(game.height) : 384;
  const maxY = minY + height - 1;
  const blockCounts = new Map<string, number>();
  const displayNames = new Map<string, string>();
  const nearestNotable = new Map<string, BlockInfo>();
  const biomes = new Set<string>();
  const minX = chunkX * 16;
  const minZ = chunkZ * 16;

  for (let x = minX; x < minX + 16; x++) {
    for (let z = minZ; z < minZ + 16; z++) {
      for (let y = minY; y <= maxY; y++) {
        const block = b.blockAt(new Vec3(x, y, z), false) as unknown as {
          name?: string;
          displayName?: string;
          biome?: string | { name?: string; displayName?: string };
        } | null;
        if (!block?.name || AIR_BLOCKS.has(block.name)) continue;

        const name = block.name;
        blockCounts.set(name, (blockCounts.get(name) ?? 0) + 1);
        displayNames.set(name, block.displayName ?? name);
        const biomeName = normalizeBiome(block.biome);
        if (biomeName) biomes.add(biomeName);

        if (isNotableBlock(name)) {
          const distance = center.distanceTo(new Vec3(x, y, z));
          const previous = nearestNotable.get(name);
          if (!previous || distance < previous.distance) {
            nearestNotable.set(name, {
              name,
              displayName: block.displayName ?? name,
              position: { x, y, z },
              distance: Math.round(distance * 100) / 100,
            });
          }
        }
      }
    }
  }

  return {
    scannedAt: Date.now(),
    minY,
    maxY,
    blockCounts,
    displayNames,
    nearestNotable,
    biomes,
  };
}

function isNotableBlock(name: string): boolean {
  return ALWAYS_NOTABLE.has(name)
    || name.endsWith('_log')
    || name.endsWith('_wood')
    || name.endsWith('_leaves')
    || name.endsWith('_ore');
}

function inferObservedFeatures(blockCounts: Map<string, number>): string[] {
  const names = Array.from(blockCounts.keys());
  const features: string[] = [];
  const hasLogs = names.some((name) => name.endsWith('_log') || name.endsWith('_wood'));
  const hasLeaves = names.some((name) => name.endsWith('_leaves'));
  if (hasLogs && hasLeaves) features.push('tree_like_blocks');
  if (names.some((name) => name.endsWith('_ore'))) features.push('ore_blocks');
  if (blockCounts.has('water')) features.push('water');
  if (blockCounts.has('lava')) features.push('lava');
  if (names.some((name) => ALWAYS_NOTABLE.has(name) && !['water', 'lava'].includes(name))) {
    features.push('utility_or_container_blocks');
  }
  return features;
}

function collectChunkEntities(
  b: Bot,
  chunkX: number,
  chunkZ: number,
  selfId: number | undefined,
): { id: number; type: string; name: string; position: { x: number; y: number; z: number } }[] {
  return Object.values(b.entities)
    .filter((entity: Entity) => {
      if (!entity.position || entity.id === selfId) return false;
      return Math.floor(entity.position.x / 16) === chunkX
        && Math.floor(entity.position.z / 16) === chunkZ;
    })
    .slice(0, 32)
    .map((entity: Entity) => ({
      id: entity.id,
      type: entity.type,
      name: entity.username ?? entity.name ?? entity.displayName ?? entity.type,
      position: {
        x: entity.position.x,
        y: entity.position.y,
        z: entity.position.z,
      },
    }));
}

function normalizeBiome(value: string | { name?: string; displayName?: string } | undefined): string | null {
  if (typeof value === 'string') return value;
  return value?.name ?? value?.displayName ?? null;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}