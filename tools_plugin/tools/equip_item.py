"""装备物品工具。

提供给 LLM 的 Tool，用于让 bot 装备物品：从背包找物品装备到手上/盔甲位，
或直接切换快捷栏槽位、卸下装备。
底层通过 bridge 的 ``equip_item`` RPC（由
``server/src/tools/equip_item.ts`` 实现），调用 mineflayer 的
``equip`` / ``unequip`` / ``setQuickBarSlot`` API。

工具语义：
- ``action='equip'``：从背包查找物品并装备到指定部位（默认主手）。
- ``action='quickbar'``：直接切换到快捷栏 0-8 号槽位（等价玩家按 1-9 键）。
- ``action='unequip'``：卸下指定部位的装备。
- ``action='status'``：查询当前手持物品。

工作流约定：
1. 用 view_inventory 确认物品在背包中。
2. 用 equip_item 装备到手上，再进行使用/放置等操作。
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


class EquipItemTool(BaseTool):
    """让 MC bot 装备物品/切换手持。"""

    name: str = "equip_item"
    description: str = (
        "让 MC bot 装备物品：从背包找物品装备到手上/盔甲位，或切换快捷栏槽位。\n\n"
        "【操作类型 action】\n"
        "- 'equip'（默认）：从背包查找 item 并装备到 destination。\n"
        "- 'quickbar'：直接切换到快捷栏 0-8 号槽位（等价按 1-9 键），需 slot 参数。\n"
        "- 'unequip'：卸下 destination 部位的装备（物品回到背包）。\n"
        "- 'status'：查询当前手持物品。\n\n"
        "【参数】\n"
        "- item：物品名（如 'iron_pickaxe'、'oak_planks'、'cooked_beef'）。\n"
        "- destination：装备部位，默认 'hand'。可选：\n"
        "  'hand'/'off-hand'（副手）/ 'head'/'torso'/'legs'/'feet'（盔甲）。\n"
        "- slot：quickbar 时快捷栏槽位 0-8。\n\n"
        "【使用时机】\n"
        "- 用户说「拿起镐子」「装备钻石剑」「穿上铁胸甲」「切换到第 2 格」等。\n"
        "- 使用/放置物品前需要先装备对应物品。\n\n"
        "【决策规则】\n"
        "1. 用 view_inventory 确认物品在背包中，再装备。\n"
        "2. 物品不在背包时如实告知用户（可能需要合成/获取）。\n"
        "3. 盔甲只能装备到对应部位。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str, "操作类型：'equip'（装备）/ 'quickbar'（切快捷栏）/ 'unequip'（卸下）/ 'status'（查询）"
        ] = "equip",
        item: Annotated[str, "物品名（equip 用），如 'iron_pickaxe'"] = "",
        destination: Annotated[
            str,
            "装备部位（equip/unequip 用）：'hand'/'off-hand'/'head'/'torso'/'legs'/'feet'，默认 'hand'",
        ] = "hand",
        slot: Annotated[float, "快捷栏槽位 0-8（quickbar 用）"] = 0.0,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行装备操作。

        Args:
            action: 操作类型。
            item: 物品名。
            destination: 装备部位。
            slot: 快捷栏槽位。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("equip", "quickbar", "unequip", "status"):
            return False, f"无效的 action: {action!r}，应为 'equip'/'quickbar'/'unequip'/'status'"

        dest_norm = (destination or "hand").strip().lower()
        if dest_norm not in ("hand", "off-hand", "head", "torso", "legs", "feet"):
            return False, f"无效的 destination: {destination!r}"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"action": action_norm, "destination": dest_norm}
        if (item or "").strip():
            args["item"] = str(item).strip()
        if action_norm == "quickbar":
            try:
                args["slot"] = int(slot)
            except (TypeError, ValueError):
                return False, f"无效的 slot: {slot!r}"

        if action_norm == "equip" and not args.get("item"):
            return False, "equip 需要 item 参数（物品名）"

        result = await bridge_service.call_rpc("equip_item", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"装备物品失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
