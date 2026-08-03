"""挖掘任务工具（高层工具）。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc


class DoTaskTool(BaseTool):
    """让 MC bot 挖掘指定方块并拾取掉落物。"""

    name: str = "do_task"
    description: str = (
        "让 MC bot 挖掘指定方块并拾取掉落物。\n\n"
        "【操作类型 action】\n"
        "- 'start'：开始挖掘任务。\n"
        "- 'stop'：停止当前任务（含取消进行中的挖掘）。\n"
        "- 'status'：查询当前任务状态。\n\n"
        "【决策规则】\n"
        "1. 目标方块必须来自用户明确指令。\n"
        "2. count 达到自动停止；超时自动停止。\n"
        "3. 目标找不到会返回「附近未找到」，如实告知。\n\n"
        "【参数】\n"
        "- target：要挖掘的方块名（如 'iron_ore'/'oak_log'）。\n"
        "- count：挖掘数量目标，默认 5，范围 [1, 32]。\n"
        "- max_time：任务时长上限（秒），默认 60，范围 [5, 300]。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str, "操作类型：'start'（开始）/ 'stop'（停止）/ 'status'（查询状态）"
        ],
        target: Annotated[str, "要挖掘的方块名（如 'iron_ore'）；start 时必需"] = "",
        count: Annotated[int, "挖掘数量目标，默认 5，范围 [1, 32]"] = 5,
        max_time: Annotated[int, "任务时长上限（秒），默认 60，范围 [5, 300]"] = 60,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行挖掘任务。

        Args:
            action: 操作类型（start/stop/status）。
            target: 要挖掘的方块名（仅 start 需要）。
            count: 挖掘数量目标（仅 start 生效）。
            max_time: 任务时长上限（仅 start 生效）。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("start", "stop", "status"):
            return False, f"无效的 action: {action!r}，应为 'start' / 'stop' / 'status'"

        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "start":
            target_norm = (target or "").strip()
            if not target_norm:
                return False, "target 不能为空：请指定要挖掘的方块名"
            args["target"] = target_norm

            c = int(count) if isinstance(count, (int, float)) else 5
            args["count"] = max(1, min(32, c))

            t = int(max_time) if isinstance(max_time, (int, float)) else 60
            args["max_time"] = max(5, min(300, t))

        return await call_bridge_rpc("do_task", args, "执行挖掘任务失败")
