/**
 * craft_item 工具：让 bot 合成指定物品。
 *
 * 接口约定（与 Python 端 CraftItemTool.execute 对齐）：
 *
 *   args = { action: 'craft' | 'recipes' | 'find_table',
 *            item?: string,                 // craft/recipes 必需
 *            count?: number,                // craft 可选，默认 1，[1,64]
 *            crafting_table?: 'auto' | 'search' | 'none',  // craft 可选
 *            radius?: number }              // find_table 可选，默认 16
 *
 *   result:
 *     craft     -> {crafted: true, item_id, requested_count, count, recipe_count,
 *                   used_table, table_position?}
 *     recipes   -> {item_id, recipes: [{requires_table, result:{id,count}, delta:[{id,count}]}]}
 *     find_table-> {found: bool, position?: {x,y,z,distance}}
 *
 * 本处理器直接调用 mineflayer 的 registry / recipesFor / craft / findBlocks。
 */

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type { Recipe } from 'prismarine-recipe';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { normalizeMcName } from '../utils.js';

export const craftItemHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('craft_item: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('craft_item: bot 实例不存在');

  const action = String(args?.action ?? 'craft').toLowerCase();

  // ---- find_table：查找附近最近工作台 ----
  if (action === 'find_table') {
    const radius = clampNumber(args?.radius, 16, 1, 64);
    const pos = findNearestBlock(b, 'crafting_table', radius);
    if (!pos) {
      return { found: false };
    }
    return {
      found: true,
      position: pos,
    };
  }

  // ---- craft / recipes：解析物品名 ----
  const itemRaw = String(args?.item ?? '').trim();
  if (!itemRaw) {
    throw new Error(`craft_item: action='${action}' 时 item 不能为空`);
  }
  const itemId = resolveItemId(b, itemRaw);
  if (itemId === null) {
    throw new Error(`craft_item: 未知物品名: ${itemRaw}`);
  }

  if (action === 'recipes') {
    return listRecipes(b, itemId);
  }

  if (action !== 'craft') {
    throw new Error(`craft_item: 未知 action '${action}'，应为 'craft' / 'recipes' / 'find_table'`);
  }

  // ---- craft：合成 ----
  const count = clampNumber(args?.count, 1, 1, 64);
  const ctRaw = String(args?.crafting_table ?? 'auto').toLowerCase();
  const ct: 'auto' | 'search' | 'none' =
    ctRaw === 'auto' || ctRaw === 'search' || ctRaw === 'none'
      ? (ctRaw as 'auto' | 'search' | 'none')
      : 'auto';

  return await craftItemWithTable(b, itemId, count, ct, null);
};

// ------------------------------------------------------------------
// 内部辅助
// ------------------------------------------------------------------

/**
 * 把物品名解析为 id。
 * 接受 'minecraft:stick' / 'stick' / 'Stick'，找不到时尝试 displayName 模糊匹配。
 */
function resolveItemId(b: Bot, item: string): number | null {
  const registry = (b as unknown as {
    registry?: {
      itemsByName?: Record<string, { id: number }>;
      itemsArray?: { id: number; name: string; displayName: string }[];
    };
  }).registry;
  if (!registry) return null;
  const name = normalizeMcName(item);
  const exact = registry.itemsByName?.[name];
  if (exact) return exact.id;
  // 模糊匹配 displayName（大小写不敏感）
  const arr = registry.itemsArray ?? [];
  const lower = item.toLowerCase();
  for (const it of arr) {
    if (it.displayName?.toLowerCase() === lower) return it.id;
  }
  return null;
}

/**
 * 列出物品可用配方（含需要/不需要工作台两组）。
 */
function listRecipes(
  b: Bot,
  itemId: number,
): {
  item_id: number;
  recipes: {
    requires_table: boolean;
    result: { id: number | null; count?: number; metadata?: number | null };
    delta: { id: number | null; count: number; metadata?: number | null }[];
  }[];
} {
  // 同时查询 2x2（false）与工作台（true）两组配方
  const r2x2 = b.recipesFor(itemId, null, null, false) ?? [];
  const rTable = b.recipesFor(itemId, null, null, true) ?? [];
  const merged: Recipe[] = [...r2x2, ...rTable.filter(r => !r2x2.includes(r))];
  return {
    item_id: itemId,
    recipes: merged.map(r => serializeRecipe(r)),
  };
}

/** 把 Recipe 序列化为 JSON 友好结构。 */
function serializeRecipe(r: Recipe): {
  requires_table: boolean;
  result: { id: number | null; count?: number; metadata?: number | null };
  delta: { id: number | null; count: number; metadata?: number | null }[];
} {
  return {
    requires_table: !!r.requiresTable,
    result: {
      id: r.result.id,
      count: r.result.count,
      metadata: r.result.metadata,
    },
    delta: (r.delta ?? []).map(d => ({
      id: d.id,
      count: d.count,
      metadata: d.metadata,
    })),
  };
}

/**
 * 合成物品，按 crafting_table 策略选择配方来源。
 *
 * 策略：
 * - 'none'：强制 2x2 背包合成表；无配方时报错。
 * - 'search'：在附近找工作台；找不到或无配方时报错。
 * - 'auto'（默认）：先试 2x2，无配方再 search 工作台。
 *
 * 工作台存在性：本方法会在 search 时调用 findNearestBlock 找最近工作台。
 */
async function craftItemWithTable(
  b: Bot,
  itemId: number,
  count: number,
  ct: 'auto' | 'search' | 'none',
  tablePos: { x: number; y: number; z: number } | null,
): Promise<{
  crafted: boolean;
  item_id: number;
  requested_count: number;
  count: number;
  recipe_count: number;
  used_table: boolean;
  table_position?: { x: number; y: number; z: number };
}> {
  // 1. 先尝试 2x2 背包合成
  let recipes: Recipe[] = [];
  if (ct !== 'search') {
    recipes = b.recipesFor(itemId, null, null, false) ?? [];
  }

  let usedTable = false;
  let pos: { x: number; y: number; z: number } | undefined;

  if (recipes.length > 0) {
    const recipe = recipes[0];
    const outputPerRecipe = recipe.result.count ?? 1;
    const recipeCount = Math.ceil(count / outputPerRecipe);
    await b.craft(recipe, recipeCount, undefined);
    return {
      crafted: true,
      item_id: itemId,
      requested_count: count,
      count: recipeCount * outputPerRecipe,
      recipe_count: recipeCount,
      used_table: false,
    };
  }

  // 2. 找工作台
  if (ct === 'none') {
    throw new Error('craft_item: 无可用 2x2 合成配方（已禁用工作台查找）');
  }

  let table: { x: number; y: number; z: number; distance: number } | null = tablePos
    ? { ...tablePos, distance: 0 }
    : findNearestBlock(b, 'crafting_table', 16);
  if (!table) {
    if (ct === 'search') {
      throw new Error('craft_item: 附近 16 范围内无工作台');
    }
    // auto 模式：再尝试用任意工作台查询配方，区分"无配方"与"需要工作台"
    const withTableRecipes = b.recipesFor(itemId, null, null, true) ?? [];
    if (withTableRecipes.length === 0) {
      throw new Error('craft_item: 无可用合成配方（2x2 与工作台均不可用）');
    }
    throw new Error('craft_item: 合成此物品需要工作台，但附近未找到工作台');
  }
  pos = { x: table.x, y: table.y, z: table.z };

  const block = b.blockAt(new Vec3(table.x, table.y, table.z), false);
  if (!block) throw new Error('craft_item: 工作台方块不可达');

  const tableRecipes = b.recipesFor(itemId, null, null, block) ?? [];
  if (tableRecipes.length === 0) {
    throw new Error('craft_item: 附近有工作台但无可用合成配方');
  }

  const recipe = tableRecipes[0];
  const outputPerRecipe = recipe.result.count ?? 1;
  const recipeCount = Math.ceil(count / outputPerRecipe);
  await b.craft(recipe, recipeCount, block);
  usedTable = true;

  return {
    crafted: true,
    item_id: itemId,
    requested_count: count,
    count: recipeCount * outputPerRecipe,
    recipe_count: recipeCount,
    used_table: usedTable,
    table_position: pos,
  };
}

/**
 * 在附近半径内查找指定方块名的最近位置。
 * 返回 {x, y, z, distance} 或 null。
 */
function findNearestBlock(
  b: Bot,
  blockName: string,
  radius: number,
): { x: number; y: number; z: number; distance: number } | null {
  const registry = (b as unknown as {
    registry?: { blocksByName?: Record<string, { id: number }> };
  }).registry;
  if (!registry?.blocksByName) return null;
  const name = normalizeMcName(blockName);
  const block = registry.blocksByName[name];
  if (!block) return null;

  const center = b.entity?.position;
  if (!center) return null;

  const positions = b.findBlocks({
    matching: block.id,
    maxDistance: radius,
    count: 1,
    useExtraInfo: false,
  });
  if (positions.length === 0) return null;
  const p = positions[0];
  return {
    x: p.x,
    y: p.y,
    z: p.z,
    distance: Math.sqrt(
      (p.x - center.x) ** 2 +
      (p.y - center.y) ** 2 +
      (p.z - center.z) ** 2,
    ),
  };
}

/** 把任意输入归一化为 [min, max] 区间的整数。 */
function clampNumber(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  let n: number;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    n = raw;
  } else if (typeof raw === 'string') {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    n = parsed;
  } else {
    return fallback;
  }
  n = Math.floor(n);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}
