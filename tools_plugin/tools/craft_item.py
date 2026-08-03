"""合成物品工具。

提供给 LLM 的 Tool，用于让 bot 合成指定物品。
底层通过 bridge 的 ``craft_item`` RPC（由
``server/src/tools/craft_item.ts`` 实现），调用 mineflayer 的
``recipesFor`` / ``craft`` API。

工具语义：
- ``action='craft'``：尝试合成 ``item`` 指定物品 ``count`` 个。
  - 默认会自动判断是否需要工作台（``crafting_table='auto'``）；
    若背包有合成表效果但无可用工作台，会失败。
  - 物品名通常以 ``minecraft:`` 前缀（如 ``minecraft:stick``），
    bridge 端会做大小写归一化与模糊匹配（registry.items 名称/ displayName）。
  - 失败原因包括：无配方、缺材料、需要工作台但附近没有、物品不存在。
- ``action='recipes'``：仅查询可用的合成配方列表（不实际合成），
  返回每个配方所需材料与产物。
- ``action='find_table'``：查询附近最近的工作台坐标，便于用户规划。

工作流约定：
1. 用 view_inventory 查看背包，判断材料是否齐全。
2. 不确定配方时先 recipes 查询。
3. 调用 craft 合成；若需要工作台且不在附近，提示用户先 goto 或放置。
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


class CraftItemTool(BaseTool):
    """让 MC bot 合成指定物品。

    通过 ``MCBridgeService.call_rpc('craft_item', args)`` 调用 bridge 的
    ``craft_item`` RPC，底层由 mineflayer 的 ``recipesFor`` / ``craft`` 实现。
    """

    name: str = "craft_item"
    description: str = (
        "让 MC bot 合成指定物品。\n\n"
        "【操作类型 action】\n"
        "- 'craft'：尝试合成 item 指定物品 count 个。\n"
        "- 'recipes'：仅查询可用合成配方列表（不实际合成）。\n"
        "- 'find_table'：查询附近最近的工作台坐标。\n\n"
        "【使用时机】\n"
        "- 用户说「合成 xxx」「做 xxx」「造几个 yyy」时调用 craft。\n"
        "- 不确定配方时先调用 recipes 查询。\n"
        "- 用户问附近有没有工作台时调用 find_table。\n\n"
        "【决策规则】\n"
        "1. 物品名建议用 minecraft: 前缀（如 'minecraft:stick'）；\n"
        "   bridge 会做大小写归一化与模糊匹配（registry.items name/displayName）。\n"
        "2. craft 前优先调用 view_inventory 检查材料是否齐全；不齐时先告知用户。\n"
        "3. craft 失败时如实告知原因（无配方/缺材料/需要工作台但附近没有/物品不存在）。\n\n"
        "【参数】\n"
        "- item：物品 id 或 displayName；action='craft'/'recipes' 时必需。\n"
        "- count：请求的成品数量，默认 1，范围 [1, 64]。配方按批次产出时会向上取整，"
        "返回 requested_count、实际 count 和 recipe_count。\n"
        "- crafting_table：craft 时可选，工作台策略：\n"
        "  'auto'（默认，自动判断是否需要工作台并就近查找）/ 'search'（强制查找附近工作台）/\n"
        "  'none'（强制用 2x2 背包合成表，仅 2x2 配方可用）。\n"
        "- search_radius：find_table 时可选，查找半径（方块），默认 16，范围 [1, 64]。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str,
            "操作类型：'craft'（合成）/ 'recipes'（查询配方）/ 'find_table'（查找工作台）",
        ],
        item: Annotated[str, "物品 id 或 displayName；craft/recipes 时必需"] = "",
        count: Annotated[int, "合成数量，默认 1，范围 [1, 64]"] = 1,
        crafting_table: Annotated[
            str,
            "工作台策略：'auto'（默认）/ 'search'（强制查找）/ 'none'（强制 2x2）",
        ] = "auto",
        search_radius: Annotated[
            int,
            "find_table 时查找半径（方块），默认 16，范围 [1, 64]",
        ] = 16,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行合成物品操作。

        Args:
            action: 操作类型（craft/recipes/find_table）。
            item: 物品 id 或 displayName（craft/recipes 必需）。
            count: 合成数量（仅 craft 生效）。
            crafting_table: 工作台策略（仅 craft 生效）。
            search_radius: 查找半径（仅 find_table 生效）。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("craft", "recipes", "find_table"):
            return (
                False,
                f"无效的 action: {action!r}，应为 'craft' / 'recipes' / 'find_table'",
            )

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"action": action_norm}
        if action_norm in ("craft", "recipes"):
            item_clean = (item or "").strip()
            if not item_clean:
                return False, f"action='{action_norm}' 时 item 不能为空"
            args["item"] = item_clean

        if action_norm == "craft":
            c = int(count) if isinstance(count, (int, float)) else 1
            if c < 1:
                c = 1
            if c > 64:
                c = 64
            args["count"] = c

            ct_norm = (crafting_table or "auto").strip().lower()
            if ct_norm not in ("auto", "search", "none"):
                return (
                    False,
                    f"无效的 crafting_table: {crafting_table!r}，应为 'auto' / 'search' / 'none'",
                )
            args["crafting_table"] = ct_norm

        if action_norm == "find_table":
            sr = int(search_radius) if isinstance(search_radius, (int, float)) else 16
            if sr < 1:
                sr = 1
            if sr > 64:
                sr = 64
            args["radius"] = sr

        result = await bridge_service.call_rpc("craft_item", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"合成失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
