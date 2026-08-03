"""进食、钓鱼、重生和生存状态工具。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc

_VALID_ACTIONS = (
    "consume",
    "fish_start",
    "fish_status",
    "fish_stop",
    "respawn",
    "status",
)


class SurvivalActionTool(BaseTool):
    """执行需要等待完成状态的生存动作。"""

    name: str = "survival_action"
    description: str = (
        "执行生存动作：consume 吃/喝主手物品；fish_start 开始钓鱼；fish_status "
        "查询是否钓到物品；fish_stop 收线；respawn 死亡后重生；status 查询生命、"
        "饥饿和手持。进食或钓鱼前先用 equip_item 装备对应物品。长任务必须轮询 "
        "fish_status，看到 outcome=caught/timeout/error 后再继续后续步骤。"
    )
    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str,
            "consume/fish_start/fish_status/fish_stop/respawn/status",
        ] = "status",
        timeout_ms: Annotated[int, "fish_start 超时毫秒，5000-300000"] = 60000,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行生存动作。"""
        action_norm = action.strip().lower()
        if action_norm not in _VALID_ACTIONS:
            return False, f"无效 action，应为 {'/'.join(_VALID_ACTIONS)}"
        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "fish_start":
            args["timeout_ms"] = timeout_ms
        return await call_bridge_rpc("survival_action", args, "生存操作失败")