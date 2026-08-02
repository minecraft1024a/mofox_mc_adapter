"""前往指定坐标工具。

提供给 LLM 的 Tool，用于让 bot 寻路到指定坐标。
底层通过 bridge 的 ``goto_position`` RPC（由
``server/src/tools/goto_position.ts`` 实现），调用 mineflayer-pathfinder
的 ``GoalBlock`` / ``GoalNear`` / ``GoalXZ`` 目标驱动寻路。

工具语义：
- ``action='goto'``：寻路到 ``position`` 指定坐标（x/y/z）。
  - ``range``：到达半径（方块），默认 0（精确到达）；>0 时使用 GoalNear。
  - ``mode``：寻路模式，'block'（精确方块，需 y）/ 'xz'（仅水平坐标）/
    'surface'（找最近可达地表，忽略 y）。
- ``action='stop'``：停止当前寻路。
- ``action='status'``：查询当前寻路状态（目标/是否到达/最后停止原因）。

工作流约定：
1. 用 get_status 确认 bot 位置；目标过远时先告知用户。
2. 用 get_surroundings 确认附近环境安全。
3. 调用 goto 寻路；寻路是长任务，立即返回但 bot 持续移动。
4. 必要时调用 status 确认是否到达。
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


class GotoPositionTool(BaseTool):
    """让 MC bot 寻路到指定坐标。

    通过 ``MCBridgeService.call_rpc('goto_position', args)`` 调用 bridge 的
    ``goto_position`` RPC，底层由 mineflayer-pathfinder 的 GoalBlock /
    GoalNear / GoalXZ 实现。
    """

    name: str = "goto_position"
    description: str = (
        "让 MC bot 寻路到指定坐标。\n\n"
        "【操作类型 action】\n"
        "- 'goto'：寻路到 x/y/z 指定坐标。\n"
        "- 'stop'：停止当前寻路。\n"
        "- 'status'：查询当前寻路状态。\n\n"
        "【使用时机】\n"
        "- 用户说「去 xxx」「到 (x,y,z)」「前往某地」时调用 goto。\n"
        "- 用户说「停下」「别走了」时调用 stop。\n"
        "- 不确定是否到达时调用 status。\n\n"
        "【决策规则】\n"
        "1. 坐标必须由用户提供，不要凭空猜测。\n"
        "2. 寻路是长任务：goto 立即返回，bot 持续移动，需后续 status 确认。\n"
        "3. 远距离寻路可能需要多次重算；目标不可达（跨海/进岩浆）时如实告知。\n\n"
        "【参数】\n"
        "- x, y, z：目标坐标；action='goto' 时必需。\n"
        "  mode='xz' 时 y 可忽略。\n"
        "- range：到达半径（方块），默认 0（精确到达），范围 [0, 8]。\n"
        "  >0 时使用 GoalNear，bot 进入半径即视为到达。\n"
        "- mode：寻路模式：\n"
        "  'block'（默认，精确方块，需 y）/\n"
        "  'xz'（仅水平坐标，用 GoalXZ）/\n"
        "  'surface'（找最近可达地表，忽略 y）。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str,
            "操作类型：'goto'（前往）/ 'stop'（停止）/ 'status'（查询状态）",
        ],
        x: Annotated[float, "目标 x 坐标；goto 时必需"] = 0.0,
        y: Annotated[
            float, "目标 y 坐标；goto mode='block' 时必需，mode='xz'/'surface' 时忽略"
        ] = 0.0,
        z: Annotated[float, "目标 z 坐标；goto 时必需"] = 0.0,
        range: Annotated[
            int,
            "到达半径（方块），默认 0（精确到达），范围 [0, 8]",
        ] = 0,
        mode: Annotated[
            str,
            "寻路模式：'block'（默认，精确方块）/ 'xz'（仅水平）/ 'surface'（地表）",
        ] = "block",
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行寻路到指定坐标。

        Args:
            action: 操作类型（goto/stop/status）。
            x/y/z: 目标坐标（仅 goto 需要，y 在 mode='xz'/'surface' 时可忽略）。
            range: 到达半径（仅 goto 生效）。
            mode: 寻路模式（仅 goto 生效）。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("goto", "stop", "status"):
            return False, f"无效的 action: {action!r}，应为 'goto' / 'stop' / 'status'"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "goto":
            for name, val in (("x", x), ("y", y), ("z", z)):
                try:
                    args[name] = int(val)
                except (TypeError, ValueError):
                    return False, f"无效的 {name} 坐标: {val!r}"

            r = int(range) if isinstance(range, (int, float)) else 0
            if r < 0:
                r = 0
            if r > 8:
                r = 8
            args["range"] = r

            mode_norm = (mode or "block").strip().lower()
            if mode_norm not in ("block", "xz", "surface"):
                return False, f"无效的 mode: {mode!r}，应为 'block' / 'xz' / 'surface'"
            args["mode"] = mode_norm

        result = await bridge_service.call_rpc("goto_position", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"前往坐标失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
