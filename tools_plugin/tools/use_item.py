"""使用物品工具。

提供给 LLM 的 Tool，用于让 bot 右键使用手持物品：吃食物/喝药水/拉弓/
扔珍珠/放烟花等。
底层通过 bridge 的 ``use_item`` RPC（由
``server/src/tools/use_item.ts`` 实现），调用 mineflayer 的
``activateItem`` / ``releaseItem`` / ``deactivateItem`` API。

工具语义：
- ``action='use'``：开始使用手持物品（吃/喝/拉弓等）。对需要持续持有的
  物品（弓/盾），这只是开始动作。
- ``action='release'``：松开（射出箭等），mineflayer 通常自动释放，兜底用。
- ``action='stop'``：立即取消使用（放下弓/盾等）。
- ``action='status'``：查询当前手持物品（不执行动作）。

工作流约定：
1. 需要特定物品时先 equip_item 装备。
2. 调用 use 开始使用；按场景决定是否需要 release/stop。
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


class UseItemTool(BaseTool):
    """让 MC bot 右键使用手持物品。"""

    name: str = "use_item"
    description: str = (
        "让 MC bot 右键使用手持物品（吃食物/喝药水/拉弓/扔珍珠等）。\n\n"
        "【操作类型 action】\n"
        "- 'use'（默认）：开始使用手持物品。\n"
        "- 'release'：松开（射出箭等，通常自动释放，兜底用）。\n"
        "- 'stop'：立即取消使用（放下弓/盾等）。\n"
        "- 'status'：查询当前手持物品（不执行动作）。\n\n"
        "【参数】\n"
        "- offhand：是否使用副手物品（默认 false，主手）。\n\n"
        "- hold_ms：use 时蓄力多久后自动释放；适用于弓和 26.2 长矛。\n\n"
        "【使用时机】\n"
        "- 用户说「吃个面包」「喝药」「拉弓射箭」「扔末影珍珠」等时调用 use。\n"
        "- 手持物品由 equip_item 决定；手持为空时 use 一般无效果。\n\n"
        "【决策规则】\n"
        "1. 先 equip_item 装备要用的物品，再调用本工具。\n"
        "2. 弓等需要蓄力的物品，拉满后自动发射；可用 status 确认状态。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str, "操作类型：'use'（使用）/ 'release'（松开）/ 'stop'（取消）/ 'status'（查询）"
        ] = "use",
        offhand: Annotated[bool, "是否使用副手物品（默认 false）"] = False,
        hold_ms: Annotated[int, "use 蓄力后自动释放的毫秒数；0 表示持续使用"] = 0,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行使用物品操作。

        Args:
            action: 操作类型。
            offhand: 是否副手。
            hold_ms: 自动释放前的蓄力毫秒数。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("use", "release", "stop", "status"):
            return False, f"无效的 action: {action!r}，应为 'use'/'release'/'stop'/'status'"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"action": action_norm, "offhand": bool(offhand)}
        if action_norm == "use" and hold_ms > 0:
            args["hold_ms"] = min(60000, int(hold_ms))

        result = await bridge_service.call_rpc("use_item", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"使用物品失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
