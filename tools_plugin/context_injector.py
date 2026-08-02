"""将 Minecraft 当前区块快照注入每次 LLM 请求。"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from src.app.plugin_system.api import service_api, stream_api
from src.core.components.base import BaseEventHandler
from src.core.components.types import EventType
from src.kernel.event import EventDecision
from src.kernel.llm import LLMPayload, ROLE, Text
from src.kernel.logger import get_logger

from .config import MCToolsConfig

if TYPE_CHECKING:
    from mc_adapter.bridge_service import MCBridgeService

logger = get_logger("mc_tools.context")

_BRIDGE_SERVICE_SIGNATURE = "mc_adapter:service:mc_bridge"
_CONTEXT_START = "<minecraft_chunk_context>"
_CONTEXT_END = "</minecraft_chunk_context>"


class MinecraftChunkContextHandler(BaseEventHandler):
    """在 Minecraft 流的每次 LLM 请求前注入当前区块快照。"""

    name = "minecraft_chunk_context"
    description = "为 Minecraft LLM 请求注入 bot 当前区块的实时环境摘要"
    init_subscribe = [EventType.BEFORE_LLM_REQUEST]
    timeout = 10.0

    async def execute(
        self,
        event_name: str,
        params: dict[str, Any],
    ) -> tuple[EventDecision, dict[str, Any]]:
        """刷新当前请求中的 Minecraft 区块上下文。"""
        if event_name != EventType.BEFORE_LLM_REQUEST.value:
            return EventDecision.PASS, params

        config = (
            self.plugin.config
            if isinstance(self.plugin.config, MCToolsConfig)
            else MCToolsConfig()
        )
        if not config.plugin.enabled or not config.context.enabled:
            return EventDecision.SUCCESS, params

        meta_data = params.get("meta_data")
        stream_id = (
            str(meta_data.get("stream_id", "")).strip()
            if isinstance(meta_data, dict)
            else ""
        )
        if not stream_id:
            return EventDecision.SUCCESS, params

        stream = await stream_api.get_stream(stream_id)
        if stream is None or str(stream.platform).lower() != "minecraft":
            return EventDecision.SUCCESS, params

        payloads = params.get("payloads")
        if not isinstance(payloads, list):
            return EventDecision.SUCCESS, params

        # LLMRequest 会在多轮工具调用间复用 payloads；先移除上一份快照，
        # 再注入本次请求的状态，避免上下文随轮次不断累积。
        refreshed_payloads = [
            payload for payload in payloads if not _is_chunk_context_payload(payload)
        ]
        params["payloads"] = refreshed_payloads

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            logger.debug("跳过区块上下文注入：MC bridge 服务未就绪")
            return EventDecision.SUCCESS, params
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
            logger.warning(f"获取 MC 区块上下文失败，按无快照继续: {error}")
            return EventDecision.SUCCESS, params

        if result.get("status") != "ok" or not isinstance(result.get("data"), dict):
            logger.warning(
                "获取 MC 区块上下文失败，按无快照继续: "
                f"{result.get('message') or result}"
            )
            return EventDecision.SUCCESS, params

        context_text = _format_chunk_context(result["data"])
        context_payload = LLMPayload(ROLE.SYSTEM, Text(context_text))
        insert_at = 0
        while (
            insert_at < len(refreshed_payloads)
            and getattr(refreshed_payloads[insert_at], "role", None) == ROLE.SYSTEM
        ):
            insert_at += 1
        refreshed_payloads.insert(insert_at, context_payload)
        logger.debug(
            f"已注入 MC 区块上下文: stream_id={stream_id[:8]}, "
            f"request={params.get('request_name', '')}"
        )
        return EventDecision.SUCCESS, params


def _is_chunk_context_payload(payload: object) -> bool:
    """判断 payload 是否为本处理器上轮注入的区块快照。"""
    if getattr(payload, "role", None) != ROLE.SYSTEM:
        return False
    content = getattr(payload, "content", None)
    if not isinstance(content, list):
        return False
    return any(
        isinstance(part, Text) and _CONTEXT_START in part.text for part in content
    )


def _format_chunk_context(data: dict[str, Any]) -> str:
    """把 bridge 返回值压缩成适合每次请求注入的文本。"""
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
