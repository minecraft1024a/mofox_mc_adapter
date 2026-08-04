"""收集物品工具（高层工具）。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc


class CollectItemTool(BaseTool):
    """让 MC bot 收集附近的指定掉落物。"""

    name: str = "collect_item"
    description: str = (
        "让 MC bot 收集附近的指定掉落物。\n\n"
        "【操作类型 action】\n"
        "- 'collect'：开始收集指定掉落物。\n"
        "- 'stop'：停止当前收集。\n"
        "- 'status'：查询当前收集状态。\n\n"
        "【决策规则】\n"
        "1. 目标必须来自用户明确指令；item 留空表示收集附近任意掉落物。\n"
        "2. max_items 达到自动停止，如实告知已收集数量。\n"
        "3. 掉落物消失（如被其他玩家捡走）会如实告知失败，不隐瞒。\n\n"
        "【参数】\n"
        "- item：物品名（如 'diamond'/'oak_log'）；留空收集任意。\n"
        "- max_distance：搜索范围（方块），默认 8，范围 [1, 32]。\n"
        "- max_items：最多收集数量，默认 5，范围 [1, 16]。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str, "操作类型：'collect'（收集）/ 'stop'（停止）/ 'status'（查询状态）"
        ],
        item: Annotated[str, "物品名（如 'diamond'）；留空表示任意物品"] = "",
        max_distance: Annotated[int, "搜索范围（方块），默认 8，范围 [1, 32]"] = 8,
        max_items: Annotated[int, "最多收集数量，默认 5，范围 [1, 16]"] = 5,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行收集物品。

        Args:
            action: 操作类型（collect/stop/status）。
            item: 物品名（仅 collect 生效，空=任意）。
            max_distance: 搜索范围（仅 collect 生效）。
            max_items: 最多收集数量（仅 collect 生效）。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("collect", "stop", "status"):
            return (
                False,
                f"无效的 action: {action!r}，应为 'collect' / 'stop' / 'status'",
            )

        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "collect":
            item_norm = (item or "").strip()
            if item_norm:
                args["item"] = item_norm

            md = int(max_distance) if isinstance(max_distance, (int, float)) else 8
            args["max_distance"] = max(1, min(32, md))

            mi = int(max_items) if isinstance(max_items, (int, float)) else 5
            args["max_items"] = max(1, min(16, mi))

        return await call_bridge_rpc("collect_item", args, "收集物品失败")
