/**
 * 即时观察：玩家状态、准星目标、在线玩家、计分板和队伍信息。
 */

import type { Bot, Player, ScoreBoard, Team } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

export const observationActionHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('observation_action: bot 未连接');
  const b = (bot as unknown as { bot: Bot | null }).bot;
  if (!b) throw new Error('observation_action: bot 实例不存在');

  const action = String(args?.action ?? 'status').trim().toLowerCase();
  if (action === 'status') return describeStatus(b);
  if (action === 'cursor') {
    const maxDistance = clampNumber(args?.max_distance, 5, 1, 64);
    const block = b.blockAtCursor(maxDistance);
    const entity = b.entityAtCursor(maxDistance);
    return {
      action,
      max_distance: maxDistance,
      block: block ? {
        name: block.name,
        display_name: block.displayName,
        position: describePosition(block.position),
        diggable: b.canDigBlock(block),
        visible: b.canSeeBlock(block),
      } : null,
      entity: entity ? {
        id: entity.id,
        name: entity.name ?? '',
        display_name: entity.displayName ?? '',
        type: entity.type,
        position: describePosition(entity.position),
      } : null,
    };
  }
  if (action === 'players') {
    return {
      action,
      players: Object.values(b.players).map(describePlayer),
      tablist: {
        header: b.tablist.header?.toString() ?? '',
        footer: b.tablist.footer?.toString() ?? '',
      },
    };
  }
  if (action === 'scoreboards') {
    return {
      action,
      scoreboards: Object.values(b.scoreboards).map(describeScoreboard),
      teams: Object.values(b.teams).map(describeTeam),
    };
  }

  throw new Error(`observation_action: 未知 action '${action}'`);
};

function describeStatus(b: Bot): Record<string, unknown> {
  const effects = Object.values(b.entity.effects ?? {}).map(effect => ({
    id: effect.id,
    amplifier: effect.amplifier,
    duration: effect.duration,
  }));
  return {
    action: 'status',
    username: b.username,
    version: b.version,
    protocol_version: b.protocolVersion,
    position: describePosition(b.entity.position),
    yaw: b.entity.yaw,
    pitch: b.entity.pitch,
    health: b.health,
    food: b.food,
    saturation: b.foodSaturation,
    oxygen: b.oxygenLevel,
    experience: b.experience,
    game: b.game,
    time: b.time,
    raining: b.isRaining,
    thunder_state: b.thunderState,
    spawn_point: describePosition(b.spawnPoint),
    effects,
    held: b.heldItem ? {
      name: b.heldItem.name,
      display_name: b.heldItem.displayName,
      count: b.heldItem.count,
      slot: b.heldItem.slot,
    } : null,
  };
}

function describePlayer(player: Player): Record<string, unknown> {
  return {
    username: player.username,
    uuid: player.uuid,
    display_name: player.displayName?.toString() ?? player.username,
    gamemode: player.gamemode,
    ping: player.ping,
    position: player.entity?.position ? describePosition(player.entity.position) : null,
  };
}

function describeScoreboard(scoreboard: ScoreBoard): Record<string, unknown> {
  return {
    name: scoreboard.name,
    title: scoreboard.title,
    items: scoreboard.items.map(item => ({
      name: item.name,
      display_name: item.displayName?.toString() ?? item.name,
      value: item.value,
    })),
  };
}

function describeTeam(team: Team): Record<string, unknown> {
  return {
    team: team.team,
    name: team.name?.toString() ?? '',
    color: team.color,
    friendly_fire: team.friendlyFire,
    collision_rule: team.collisionRule,
    members: team.members,
  };
}

function describePosition(position: { x: number; y: number; z: number } | undefined): Record<string, number> | null {
  return position ? { x: position.x, y: position.y, z: position.z } : null;
}

function clampNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}