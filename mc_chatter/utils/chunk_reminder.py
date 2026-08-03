"""区块上下文 → stream 私有 system reminder 转换器。

本模块把原 ``mc_tools.context_injector.MinecraftChunkContextHandler`` 的
「在 BEFORE_LLM_REQUEST 直接插入 payload」改写为「写入 stream 私有 reminder
bucket」，让 NDFC chatter 通过 ``create_request(with_reminder="actor")``
自动拾取，无需修改会话逻辑。

调用链：

1. ``MCChatter`` 在每次会话循环顶部调用 :func:`refresh_chunk_reminder`。
2. 本模块通过 ``service_api.get_service("mc_adapter:service:mc_bridge")``
   软查找 bridge 服务，调用 ``get_chunk_context`` RPC。
3. 把返回数据格式化为文本，通过 ``prompt_api.add_stream_reminder`` 写入
   ``stream:{stream_id}:actor`` 私有 bucket（name 固定为
   ``minecraft_chunk_context``，每次覆盖）。
4. NDFC ``create_request(with_reminder="actor")`` 时自动拾取全局 + 流私有
   两个 actor bucket，区块上下文随之进入 LLM payload。

设计要点：

- **不订阅 BEFORE_LLM_REQUEST**：原 handler 在 LLM 请求前直接插 payload，
  与 NDFC 多轮工具调用复用 payloads 的机制冲突（需要先移除旧快照再注入）。
  改用 reminder 存储后，bucket 内只保留最新一份，NDFC 每轮 create_request
  自然拾取最新内容，无需手动清理。
- **失败不阻断会话**：bridge 未就绪 / RPC 失败 / 数据异常时只写 DEBUG 日志，
  reminder 不更新（保留上一次内容或为空），会话照常进行。
- **格式化逻辑与原 handler 完全一致**：``_format_chunk_context`` 及其辅助
  函数从 ``context_injector.py`` 原样迁移，保证 LLM 看到的上下文形态不变。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from src.app.plugin_system.api import service_api
from src.app.plugin_system.api.log_api import get_logger
from src.app.plugin_system.api.prompt_api import add_stream_reminder

if TYPE_CHECKING:
    from mc_adapter.bridge_service import MCBridgeService

    from ..config import MCChatterConfig

logger = get_logger("mc_chatter.context")

#: 本插件依赖的 bridge 服务签名。
_BRIDGE_SERVICE_SIGNATURE = "mc_adapter:service:mc_bridge"

#: reminder bucket 名称。NDFC chatter ``create_request(with_reminder="actor")``
#: 时会同时拾取全局 ``actor`` bucket 和 ``stream:{stream_id}:actor`` 私有 bucket，
#: 本模块写入后者，避免污染其他聊天流。
_REMINDER_BUCKET = "actor"

#: reminder name。每次覆盖同一 name，保证 bucket 内只保留最新一份快照。
_REMINDER_NAME = "minecraft_chunk_context"

#: 上下文文本的外层标记，便于 LLM 识别区块快照边界（与原 handler 保持一致）。
_CONTEXT_START = "<minecraft_chunk_context>"
_CONTEXT_END = "</minecraft_chunk_context>"


async def refresh_chunk_reminder(
    *,
    stream_id: str,
    config: "MCChatterConfig | None",
) -> bool:
    """拉取当前区块快照并刷新 stream 私有 reminder。

    Args:
        stream_id: 当前聊天流 ID。
        config: 本插件配置实例；为 ``None`` 或 ``context.enabled=False`` 时
            直接跳过（返回 ``False``）。

    Returns:
        bool: 是否成功刷新 reminder。``True`` 表示已写入最新快照；
        ``False`` 表示跳过 / 失败（会话不受影响）。
    """
    if config is None or not config.plugin.enabled or not config.context.enabled:
        return False

    service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
    if service is None:
        logger.debug("跳过区块上下文刷新：MC bridge 服务未就绪")
        return False
    bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

    try:
        result = await bridge_service.call_rpc(
            "get_chunk_context",
            {
                "cache_ttl_ms": int(config.context.cache_ttl_seconds * 1000),
                "max_block_types": config.context.max_block_types,
                "max_notable_blocks": config.context.max_notable_blocks,
                "structure_radius": config.context.structure_scan_radius_chunks,
            },
            timeout=config.context.rpc_timeout_seconds,
        )
    except Exception as error:  # noqa: BLE001
        logger.warning(f"获取 MC 区块上下文失败，reminder 不更新: {error}")
        return False

    if result.get("status") != "ok" or not isinstance(result.get("data"), dict):
        logger.warning(
            "获取 MC 区块上下文失败，reminder 不更新: "
            f"{result.get('message') or result}"
        )
        return False

    context_text = _format_chunk_context(result["data"])
    try:
        add_stream_reminder(
            stream_id=stream_id,
            bucket=_REMINDER_BUCKET,
            name=_REMINDER_NAME,
            content=context_text,
        )
    except Exception as error:  # noqa: BLE001
        logger.warning(f"写入 MC 区块上下文 reminder 失败: {error}")
        return False

    logger.debug(
        f"已刷新 MC 区块上下文 reminder: stream_id={stream_id[:8]}, "
        f"len={len(context_text)}"
    )
    return True


def _format_chunk_context(data: dict[str, Any]) -> str:
    """把 bridge 返回值压缩成适合 reminder 注入的文本。

    与原 ``context_injector._format_chunk_context`` 完全一致，从该文件迁移。
    """
    position = _dict(data.get("position"))
    chunk = _dict(data.get("chunk"))
    bounds = _dict(chunk.get("bounds"))
    structures = _dict(data.get("structures"))
    structure_registry = _dict(data.get("structure_registry"))

    lines = [
        _CONTEXT_START,
        "以下是 bridge 在本次请求前读取的真实游戏状态，不是用户叙述。",
        (
            "位置: "
            f"({_number(position.get('x'))}, {_number(position.get('y'))}, "
            f"{_number(position.get('z'))}); 维度: {data.get('dimension', 'unknown')}"
        ),
        (
            f"当前区块: ({chunk.get('x', '?')}, {chunk.get('z', '?')}); "
            f"X={bounds.get('min_x', '?')}..{bounds.get('max_x', '?')}, "
            f"Z={bounds.get('min_z', '?')}..{bounds.get('max_z', '?')}, "
            f"Y={bounds.get('min_y', '?')}..{bounds.get('max_y', '?')}"
        ),
    ]

    biomes = _string_list(data.get("biomes"))
    lines.append(f"生物群系: {', '.join(biomes) if biomes else '未识别'}")

    observed_features = _string_list(data.get("observed_features"))
    lines.append(
        "方块推断特征（仅辅助，不是原版结构 ID）: "
        + (", ".join(observed_features) if observed_features else "无显著特征")
    )

    if structures.get("available") is True:
        lines.append(
            "原版结构数据: server Anvil NBT 精确读取；"
            f"附近扫描半径 {structures.get('scan_radius_chunks', '?')} 区块"
        )
        lines.append(
            "当前相交原版结构: " + _format_structures(structures.get("intersecting"))
        )
        lines.append(
            "当前区块起始原版结构: " + _format_structures(structures.get("starts_here"))
        )
        lines.append(
            "附近原版结构: " + _format_structures(structures.get("nearby"), limit=12)
        )
    else:
        lines.append(
            "原版结构数据: " + str(structures.get("reason", "服务端 Anvil NBT 不可用"))
        )

    block_summary = data.get("block_summary")
    if isinstance(block_summary, list):
        blocks = []
        for item in block_summary:
            row = _dict(item)
            if row:
                blocks.append(f"{row.get('name', '?')}×{row.get('count', '?')}")
        lines.append(f"主要方块: {', '.join(blocks) if blocks else '无'}")

    notable_blocks = data.get("notable_blocks")
    if isinstance(notable_blocks, list):
        notable = []
        for item in notable_blocks:
            row = _dict(item)
            block_position = _dict(row.get("position"))
            if row and block_position:
                notable.append(
                    f"{row.get('name', '?')}@({block_position.get('x', '?')},"
                    f"{block_position.get('y', '?')},{block_position.get('z', '?')})"
                    f" 距离{_number(row.get('distance'))}"
                )
        lines.append(f"最近资源/设施: {'; '.join(notable) if notable else '无'}")

    entities = data.get("entities")
    if isinstance(entities, list):
        entity_items = []
        for item in entities:
            row = _dict(item)
            entity_position = _dict(row.get("position"))
            if row and entity_position:
                entity_items.append(
                    f"{row.get('name', row.get('type', '?'))}"
                    f"@({_number(entity_position.get('x'))},"
                    f"{_number(entity_position.get('y'))},"
                    f"{_number(entity_position.get('z'))})"
                )
        lines.append(f"区块内实体: {', '.join(entity_items) if entity_items else '无'}")

    lines.extend(
        [
            "结构标识可用性: "
            + (
                "可用"
                if structure_registry.get("available") is True
                else str(structure_registry.get("reason", "不可用"))
            ),
            "需要精确操作目标时仍应调用 get_surroundings 等工具确认最新坐标。",
            _CONTEXT_END,
        ]
    )
    return "\n".join(lines)


def _format_structures(value: object, *, limit: int = 16) -> str:
    """紧凑格式化原版结构实例，保留 ID 和精确位置。"""
    if not isinstance(value, list):
        return "无"
    items: list[str] = []
    for item in value[:limit]:
        row = _dict(item)
        if not row:
            continue
        structure_id = str(row.get("id", "?") or "?")
        family_id = str(row.get("family_id", "") or "")
        start_chunk = _dict(row.get("start_chunk"))
        bounding_box = _dict(row.get("bounding_box"))
        minimum = _dict(bounding_box.get("min"))
        maximum = _dict(bounding_box.get("max"))
        details = [
            structure_id,
            (f"起点区块({start_chunk.get('x', '?')},{start_chunk.get('z', '?')})"),
        ]
        if family_id and family_id != structure_id:
            details.append(f"结构族={family_id}")
        if minimum and maximum:
            details.append(
                "包围盒="
                f"({minimum.get('x', '?')},{minimum.get('y', '?')},"
                f"{minimum.get('z', '?')}).."
                f"({maximum.get('x', '?')},{maximum.get('y', '?')},"
                f"{maximum.get('z', '?')})"
            )
        details.append(f"距离={_number(row.get('distance_blocks'))}")
        templates = _string_list(row.get("templates"))
        if templates:
            details.append(f"模板={','.join(templates)}")
        items.append(" ".join(details))
    if len(value) > limit:
        items.append(f"另有{len(value) - limit}项")
    return "; ".join(items) if items else "无"


def _dict(value: object) -> dict[str, Any]:
    """把未知值安全收窄为字典。"""
    return value if isinstance(value, dict) else {}


def _string_list(value: object) -> list[str]:
    """把未知列表安全转换为非空字符串列表。"""
    if not isinstance(value, list):
        return []
    return [str(item) for item in value if str(item).strip()]


def _number(value: object) -> str:
    """紧凑格式化坐标与距离。"""
    if isinstance(value, (int, float)):
        return f"{value:.2f}".rstrip("0").rstrip(".")
    return str(value if value is not None else "?")
