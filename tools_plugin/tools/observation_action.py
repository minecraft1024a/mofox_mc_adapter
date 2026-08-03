"""准星、玩家、环境和计分板观察工具。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc

_VALID_ACTIONS = ("status", "cursor", "players", "scoreboards")


class ObservationActionTool(BaseTool):
    """读取 bot 做下一步决策所需的即时游戏状态。"""

    name: str = "observation_action"
    description: str = (
        "读取即时状态：status 返回版本、协议、坐标、视角、生命、饥饿、氧气、经验、"
        "维度、天气、时间、效果与手持；cursor 返回准星下方块/实体；players 返回在线"
        "玩家与 tablist；scoreboards 返回计分板和队伍。大范围方块/实体扫描仍用 "
        "get_surroundings。执行复合生存任务前后应使用 status 或 cursor 验证结果。"
    )
    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[str, "status/cursor/players/scoreboards"] = "status",
        max_distance: Annotated[float, "cursor 最大距离，1-64"] = 5.0,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """读取即时观察数据。"""
        action_norm = action.strip().lower()
        if action_norm not in _VALID_ACTIONS:
            return False, f"无效 action，应为 {'/'.join(_VALID_ACTIONS)}"
        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "cursor":
            args["max_distance"] = max_distance
        return await call_bridge_rpc("observation_action", args, "观察失败")