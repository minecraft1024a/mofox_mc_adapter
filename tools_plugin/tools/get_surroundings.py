"""获取周围方块与实体工具。

提供给 LLM 的 Tool，用于查询 bot 周围的方块和实体（玩家/生物/掉落物等）。
底层通过 bridge 的 ``get_surroundings`` RPC（由
``server/src/tools/get_surroundings.ts`` 实现），结合
mineflayer 的 ``findBlocks`` 与 ``entities`` API 收集局部信息。

工具语义：
- 单次查询，无副作用。
- 用于"周围有什么""附近有什么玩家/怪物""附近有没有 xxx 方块"等意图。
- ``radius`` 控制扫描半径（方块），默认 8；上限与 bot 客户端视距同步
  （= 视距区块数 × 16，通常 128 格）。配合 block_filter 时可用大半径
  （如 32~128）在已加载区块内搜寻远处资源。
- ``block_filter`` 可指定方块名（如 "minecraft:oak_log"）只返回匹配项；
  留空时返回附近所有方块的去重摘要（半径限制 16）。
- ``entity_filter`` 可指定实体类型（"player"/"mob"/"item"/"all"）。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any

from src.app.plugin_system.api import service_api
from src.app.plugin_system.base import BaseTool
from src.kernel.logger import get_logger

if TYPE_CHECKING:
    from mc_adapter.bridge_service import MCBridgeService

logger = get_logger("mc_tools")

_BRIDGE_SERVICE_SIGNATURE = "mc_adapter:service:mc_bridge"


class GetSurroundingsTool(BaseTool):
    """查看 MC bot 周围方块与实体。

    返回结构化字典，包含附近方块列表与实体列表。
    方块列表按距离排序；实体列表标注类型/名称/距离。
    """

    name: str = "get_surroundings"
    description: str = (
        "查询 MC bot 周围的方块与实体（玩家/生物/掉落物）。\n\n"
        "【使用时机】\n"
        "- 用户问「周围有什么」「附近有谁」「附近有没有 xxx」等。\n"
        "- 调用 break_block 前定位目标方块位置。\n"
        "- 跟随/前往前确认附近环境是否安全。\n\n"
        "【参数】\n"
        "- radius：扫描半径（方块），默认 8；上限与 bot 视距同步（= 视距区块数 × 16，\n"
        "  通常 128）。配合 block_filter 可用大半径在已加载区块内搜寻远处资源\n"
        "  （如找树/矿用 32~128）。过大且无过滤可能耗时。\n"
        "- block_filter：可选，仅返回匹配的方块名。支持：\n"
        "  - 完整 id：'minecraft:oak_log' / 'oak_log'\n"
        "  - 模糊后缀/包含（≥3 字符）：'log' 会匹配 oak_log/birch_log/spruce_log 等\n"
        "  - displayName：'Oak Log' 也能命中\n"
        "  - 组合多个：可传数组如 ['oak_log', 'birch_log']（匹配任一）\n"
        "  留空返回附近所有方块的去重摘要（最多 64 个，半径限制 16）。\n"
        "- entity_filter：可选，过滤实体类型：\n"
        "  'player'（玩家）/ 'mob'（怪物与生物）/ 'item'（掉落物）/\n"
        "  'all'（全部，默认）。\n\n"
        "【返回字段】\n"
        "- blocks：[{name, position:{x,y,z}, distance}]，按距离升序\n"
        "- entities：[{type, name, position:{x,y,z}, distance, uuid?}]，按距离升序\n"
        "- center：bot 当前坐标\n"
        "- radius：实际扫描半径"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        radius: Annotated[
            int,
            "扫描半径（方块），默认 8；上限与 bot 视距同步（通常 128）；配合 block_filter 可用大半径搜寻远处资源",
        ] = 8,
        block_filter: Annotated[
            str,
            "可选方块名过滤（如 'minecraft:oak_log'、'log'、['oak_log','birch_log']）；留空返回附近所有方块去重摘要",
        ] = "",
        entity_filter: Annotated[
            str,
            "可选实体类型过滤：'player' / 'mob' / 'item' / 'all'（默认 all）",
        ] = "all",
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """查询 bot 周围方块与实体。

        Args:
            radius: 扫描半径（方块），默认 8；上限与 bot 视距同步（通常 128）。
            block_filter: 可选方块名过滤。
            entity_filter: 可选实体类型过滤。

        Returns:
            (是否成功, 周围环境字典)。
        """
        r = int(radius) if isinstance(radius, (int, float)) else 8
        if r < 1:
            r = 1
        # 上限交给 bridge 端（与视距同步截断），这里只做基本合理性保护
        if r > 256:
            r = 256

        entity_filter_norm = (entity_filter or "all").strip().lower()
        if entity_filter_norm not in ("player", "mob", "item", "all"):
            return (
                False,
                f"无效的 entity_filter: {entity_filter!r}，应为 'player'/'mob'/'item'/'all'",
            )

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {
            "radius": r,
            "entity_filter": entity_filter_norm,
        }
        # block_filter 支持字符串或字符串数组（匹配任一）
        if isinstance(block_filter, (list, tuple)):
            cleaned = [str(x).strip() for x in block_filter if str(x).strip()]
            if cleaned:
                args["block_filter"] = cleaned
        elif isinstance(block_filter, str) and block_filter.strip():
            args["block_filter"] = block_filter.strip()

        result = await bridge_service.call_rpc("get_surroundings", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"查询周围环境失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
