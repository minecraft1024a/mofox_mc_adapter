"""丢弃物品工具。

提供给 LLM 的 Tool，用于让 bot 丢弃背包中的物品（对应玩家按 Q 键）。
底层通过 bridge 的 ``drop_item`` RPC（由
``server/src/tools/drop_item.ts`` 实现），调用 mineflayer 的
``tossStack`` / ``toss`` API。

工具语义：
- 按 ``slot`` 精确指定槽位（view_inventory 返回），或按 ``item`` 名称查找。
- ``count`` 指定丢弃数量（默认整组），1-64。

工作流约定：
1. 用 view_inventory 确认物品所在槽位/名称。
2. 调用本工具丢弃；丢弃后物品成为掉落物（可用 get_surroundings 看到）。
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


class DropItemTool(BaseTool):
    """让 MC bot 丢弃背包中的物品。"""

    name: str = "drop_item"
    description: str = (
        "让 MC bot 丢弃背包中的物品（对应玩家按 Q 键）。\n\n"
        "【参数】\n"
        "- item：物品名（如 'dirt'、'oak_log'），与 slot 二选一。\n"
        "- slot：背包槽位（view_inventory 返回），优先于 item。\n"
        "- count：丢弃数量，默认整组；范围 1-64。\n\n"
        "【使用时机】\n"
        "- 用户说「把泥土扔掉」「丢掉多余的物品」等时调用。\n\n"
        "【决策规则】\n"
        "1. 用 view_inventory 确认物品在背包中及槽位。\n"
        "2. 丢弃不可逆，确认用户意图后再丢。\n"
        "3. 丢弃后物品成为掉落物，可被捡起。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        item: Annotated[str, "物品名，如 'dirt'（与 slot 二选一）"] = "",
        slot: Annotated[float, "背包槽位（view_inventory 返回），优先于 item"] = 0.0,
        count: Annotated[float, "丢弃数量，默认整组；范围 1-64"] = 0.0,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行丢弃物品操作。

        Args:
            item: 物品名。
            slot: 槽位。
            count: 数量。

        Returns:
            (是否成功, 结果)。
        """
        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {}
        if (item or "").strip():
            args["item"] = str(item).strip()
        try:
            if slot:
                args["slot"] = int(slot)
        except (TypeError, ValueError):
            return False, f"无效的 slot: {slot!r}"
        try:
            if count:
                args["count"] = int(count)
        except (TypeError, ValueError):
            return False, f"无效的 count: {count!r}"

        if not args.get("item") and "slot" not in args:
            return False, "需要 item（物品名）或 slot（槽位）参数"

        result = await bridge_service.call_rpc("drop_item", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"丢弃物品失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
