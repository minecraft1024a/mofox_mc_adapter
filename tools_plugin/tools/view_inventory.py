"""查看当前物品/背包装备工具。

提供给 LLM 的 Tool，用于查询 bot 当前背包内容、装备、手持物品。
底层通过 bridge 的 ``view_inventory`` RPC（由
``server/src/tools/view_inventory.ts`` 实现）查询 mineflayer 的
``bot.inventory`` 与 ``bot.heldItem`` 等 API。

工具语义：
- 单次查询，无副作用。
- 用于"我有什么""背包里有什么""我手上拿的是什么"等意图。
- 不修改任何状态，可频繁调用。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated

from src.app.plugin_system.api import service_api
from src.app.plugin_system.base import BaseTool
from src.kernel.logger import get_logger

if TYPE_CHECKING:
    from mc_adapter.bridge_service import MCBridgeService

logger = get_logger("mc_tools")

_BRIDGE_SERVICE_SIGNATURE = "mc_adapter:service:mc_bridge"


class ViewInventoryTool(BaseTool):
    """查看 MC bot 当前背包内容。

    返回结构化字典，包含：
    - held_item：当前手持物品
    - armor：四件装备（头/胸/腿/脚）
    - inventory：背包物品列表（slot/name/count/durability）
    - free_slots：可用空槽位数
    """

    name: str = "view_inventory"
    description: str = (
        "查看 MC bot 当前背包内容、装备和手持物品。\n\n"
        "【使用时机】\n"
        "- 用户问「我有什么」「背包里有什么」「手上拿的是什么」「我有xxx吗」等。\n"
        "- 调用 craft/break_block 前确认是否有相应材料或工具。\n"
        "- 判断是否需要先收集材料再合成。\n\n"
        "【返回字段】\n"
        "- held_item：当前手持物品（name/count/durability）\n"
        "- armor：装备列表（slot/name）\n"
        "- inventory：背包物品列表（slot/name/count/durability）\n"
        "- free_slots：可用空槽位数\n"
        "- total_slots：背包容槽位数"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """查看 bot 当前背包。

        Returns:
            (是否成功, 背包字典)。成功时 result 形如::

                {"held_item": {"name": "minecraft:diamond_sword", "count": 1, "durability": 100},
                 "armor": [{"slot": "head", "name": "..."}, ...],
                 "inventory": [{"slot": 0, "name": "...", "count": 64, "durability": null}, ...],
                 "free_slots": 27,
                 "total_slots": 36}
        """
        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        result = await bridge_service.call_rpc("view_inventory", {})
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"查看背包失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
