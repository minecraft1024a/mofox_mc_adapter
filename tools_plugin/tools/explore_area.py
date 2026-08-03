"""探索区域工具（高层工具）。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc


class ExploreAreaTool(BaseTool):
    """让 MC bot 在指定区域自动探索。"""

    name: str = "explore_area"
    description: str = (
        "让 MC bot 在指定区域自动探索。\n\n"
        "【操作类型 action】\n"
        "- 'start'：开始探索指定区域。\n"
        "- 'stop'：停止当前探索。\n"
        "- 'status'：查询当前探索状态。\n\n"
        "【决策规则】\n"
        "1. 中心坐标必须来自用户明确指令；center_x/center_z 都为 0 时以 bot 当前位置为中心。\n"
        "2. 受伤时自动停止（auto_stop_on_damage=true），可关闭。\n"
        "3. 时长到期自动停止；start 立即返回，bot 持续探索，用 status 确认进度。\n\n"
        "【参数】\n"
        "- center_x/center_z：探索中心坐标，默认 0（以 bot 当前位置为中心）。\n"
        "- radius：探索半径（方块），默认 16，范围 [1, 64]。\n"
        "- duration_seconds：探索时长（秒），默认 60，范围 [5, 300]。\n"
        "- auto_stop_on_damage：受伤是否自动停止，默认 true。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str, "操作类型：'start'（开始）/ 'stop'（停止）/ 'status'（查询状态）"
        ],
        center_x: Annotated[
            float, "探索中心 x 坐标；0 表示以 bot 当前位置为中心"
        ] = 0.0,
        center_z: Annotated[
            float, "探索中心 z 坐标；0 表示以 bot 当前位置为中心"
        ] = 0.0,
        radius: Annotated[int, "探索半径（方块），默认 16，范围 [1, 64]"] = 16,
        duration_seconds: Annotated[int, "探索时长（秒），默认 60，范围 [5, 300]"] = 60,
        auto_stop_on_damage: Annotated[bool, "受伤是否自动停止，默认 true"] = True,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行探索区域。

        Args:
            action: 操作类型（start/stop/status）。
            center_x: 探索中心 x 坐标（仅 start 生效，0 不传）。
            center_z: 探索中心 z 坐标（仅 start 生效，0 不传）。
            radius: 探索半径（仅 start 生效）。
            duration_seconds: 探索时长（仅 start 生效）。
            auto_stop_on_damage: 受伤是否自动停止（仅 start 生效）。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("start", "stop", "status"):
            return False, f"无效的 action: {action!r}，应为 'start' / 'stop' / 'status'"

        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "start":
            # 中心坐标非 0 时才传；全 0 表示以 bot 当前位置为中心（bridge 端解析）。
            cx = float(center_x) if isinstance(center_x, (int, float)) else 0.0
            cz = float(center_z) if isinstance(center_z, (int, float)) else 0.0
            if cx != 0.0:
                args["center_x"] = cx
            if cz != 0.0:
                args["center_z"] = cz

            r = int(radius) if isinstance(radius, (int, float)) else 16
            args["radius"] = max(1, min(64, r))

            d = (
                int(duration_seconds)
                if isinstance(duration_seconds, (int, float))
                else 60
            )
            args["duration_seconds"] = max(5, min(300, d))

            args["auto_stop_on_damage"] = bool(auto_stop_on_damage)

        return await call_bridge_rpc("explore_area", args, "探索区域失败")
