"""睡觉/醒来工具。

提供给 LLM 的 Tool，用于让 bot 睡觉（右键床）或醒来（下床）。
底层通过 bridge 的 ``sleep_action`` RPC（由
``server/src/tools/sleep_action.ts`` 实现），调用 mineflayer 的
``sleep`` / ``wake`` API。

工具语义：
- ``action='sleep'``：在指定床坐标睡觉（需 x/y/z，夜晚或雷暴时可跳过夜晚）。
- ``action='wake'``：醒来下床。
- ``action='status'``：查询是否在睡觉。

工作流约定：
1. 用 get_surroundings 找到床的位置。
2. 靠近床（约 2 格内）后调用 sleep。
3. 白天/有怪物接近时睡觉会被服务器拒绝。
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


class SleepActionTool(BaseTool):
    """让 MC bot 睡觉/醒来。"""

    name: str = "sleep_action"
    description: str = (
        "让 MC bot 睡觉（右键床）或醒来（下床）。\n\n"
        "【操作类型 action】\n"
        "- 'sleep'（默认）：在床坐标睡觉，需 x/y/z。\n"
        "- 'wake'：醒来下床。\n"
        "- 'status'：查询是否在睡觉。\n\n"
        "【使用时机】\n"
        "- 用户说「睡觉」「天黑了去睡觉」「起来」等时调用。\n\n"
        "【决策规则】\n"
        "1. 睡觉需要床在约 2 格内；用 get_surroundings 找床，过远先靠近。\n"
        "2. 白天/附近有怪物时睡觉会被服务器拒绝，如实告知用户。\n"
        "3. 睡觉可跳过夜晚，醒来后恢复。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str, "操作类型：'sleep'（睡觉）/ 'wake'（醒来）/ 'status'（查询）"
        ] = "sleep",
        x: Annotated[float, "床 x 坐标（sleep 用）"] = 0.0,
        y: Annotated[float, "床 y 坐标（sleep 用）"] = 0.0,
        z: Annotated[float, "床 z 坐标（sleep 用）"] = 0.0,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行睡觉/醒来操作。

        Args:
            action: 操作类型。
            x/y/z: 床坐标。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("sleep", "wake", "status"):
            return False, f"无效的 action: {action!r}，应为 'sleep'/'wake'/'status'"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "sleep":
            for name, val in (("x", x), ("y", y), ("z", z)):
                try:
                    args[name] = int(val)
                except (TypeError, ValueError):
                    return False, f"无效的 {name} 坐标: {val!r}"

        result = await bridge_service.call_rpc("sleep_action", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"睡觉操作失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
