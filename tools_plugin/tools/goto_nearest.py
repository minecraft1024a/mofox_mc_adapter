"""前往最近目标工具(高层工具)。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc


class GotoNearestTool(BaseTool):
    """让 MC bot 寻路到最近的指定方块或实体。"""

    name: str = "goto_nearest"
    description: str = (
        "让 MC bot 寻路到最近的指定方块或实体。\n\n"
        "【操作类型 action】\n"
        "- 'goto'：查找并前往最近的 target。\n"
        "- 'stop'：停止当前寻路。\n"
        "- 'status'：查询当前寻路状态。\n\n"
        "【决策规则】\n"
        "1. 目标必须来自用户明确指令。\n"
        "2. kind 不确定时省略，bot 自动尝试 block 再 entity。\n"
        "3. 找不到目标会返回「附近 N 格内未找到」，如实告知。\n\n"
        "【参数】\n"
        "- target：目标名（方块如 'oak_log'/'iron_ore'；实体如 'cow'/'zombie'）。\n"
        "- kind：'block' / 'entity'，默认自动判断。\n"
        "- range：到达半径（方块），默认 2，范围 [0, 8]。\n"
        "- max_distance：搜索范围上限（方块），默认 64，上限 128。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str, "操作类型：'goto'（前往）/ 'stop'（停止）/ 'status'（查询状态）"
        ],
        target: Annotated[str, "目标名：方块名或实体/玩家名；goto 时必需"] = "",
        kind: Annotated[str, "目标类型：'block' / 'entity'，默认自动判断"] = "",
        range: Annotated[int, "到达半径（方块），默认 2，范围 [0, 8]"] = 2,
        max_distance: Annotated[int, "搜索范围上限（方块），默认 64，上限 128"] = 64,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行前往最近目标。

        Args:
            action: 操作类型（goto/stop/status）。
            target: 目标名（仅 goto 需要）。
            kind: 目标类型（block/entity，仅 goto 生效）。
            range: 到达半径（仅 goto 生效）。
            max_distance: 搜索范围上限（仅 goto 生效）。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("goto", "stop", "status"):
            return False, f"无效的 action: {action!r}，应为 'goto' / 'stop' / 'status'"

        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "goto":
            target_norm = (target or "").strip()
            if not target_norm:
                return False, "target 不能为空：请指定要前往的方块或实体名"
            args["target"] = target_norm

            kind_norm = (kind or "").strip().lower()
            if kind_norm and kind_norm not in ("block", "entity"):
                return (
                    False,
                    f"无效的 kind: {kind!r}，应为 'block' / 'entity' / 留空自动",
                )
            if kind_norm:
                args["kind"] = kind_norm

            r = int(range) if isinstance(range, (int, float)) else 2
            args["range"] = max(0, min(8, r))

            md = int(max_distance) if isinstance(max_distance, (int, float)) else 64
            args["max_distance"] = max(8, min(128, md))

        return await call_bridge_rpc("goto_nearest", args, "前往最近目标失败")
