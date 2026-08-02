"""按键控制工具。

提供给 LLM 的 Tool，用于控制 bot 的按键状态（对应玩家键盘操作）：
W/A/S/D 前后左右、空格跳跃、Shift 潜行、Ctrl 冲刺。
底层通过 bridge 的 ``set_controls`` RPC（由
``server/src/tools/set_controls.ts`` 实现），调用 mineflayer 的
``setControlState`` / ``clearControlStates`` / ``getControlState`` API。

工具语义：
- ``action='set'``：设置某个按键为按下（state=true）或松开（state=false）。
- ``action='clear'``：松开指定按键。
- ``action='clear_all'``：松开所有按键（停止移动）。
- ``action='status'``：查询当前按键状态。

注意：按键是"持续按住"语义——set('forward', true) 后 bot 会一直前进，
直到 set('forward', false) 或 clear_all。与寻路（goto_position）冲突，
寻路过程中会覆盖按键状态。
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

_VALID_CONTROLS = ("forward", "back", "left", "right", "jump", "sprint", "sneak")


class SetControlsTool(BaseTool):
    """控制 MC bot 的按键状态（移动/跳跃/潜行/冲刺）。"""

    name: str = "set_controls"
    description: str = (
        "控制 MC bot 的按键状态（对应玩家键盘：W/A/S/D 前后左右、空格跳跃、"
        "Shift 潜行、Ctrl 冲刺）。\n\n"
        "【操作类型 action】\n"
        "- 'set'（默认）：设置按键为按下（state=true）或松开（state=false）。\n"
        "- 'clear'：松开指定按键。\n"
        "- 'clear_all'：松开所有按键（立即停止移动）。\n"
        "- 'status'：查询当前按键状态。\n\n"
        "【参数】\n"
        "- control：按键名，可选：'forward'/'back'/'left'/'right'/'jump'/"
        "'sprint'/'sneak'。\n"
        "- state：set 时是否按下，默认 true。\n\n"
        "【使用时机】\n"
        "- 用户说「往前走」「跳一下」「潜行」「冲刺」「停下来」等时调用。\n"
        "- 精确移动（如走到悬崖边）可用 forward+sneak 组合。\n\n"
        "【决策规则】\n"
        "1. 按键是持续按住语义：设置 forward=true 后需在合适时机 forward=false。\n"
        "2. 与 goto_position 寻路冲突：寻路时会覆盖按键状态。\n"
        "3. 移动结束后务必 clear_all 或松开按键，避免 bot 持续移动。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str, "操作类型：'set'（设置）/ 'clear'（松开）/ 'clear_all'（全部松开）/ 'status'（查询）"
        ] = "set",
        control: Annotated[
            str, "按键名：'forward'/'back'/'left'/'right'/'jump'/'sprint'/'sneak'"
        ] = "",
        state: Annotated[bool, "set 时是否按下，默认 true"] = True,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行按键控制操作。

        Args:
            action: 操作类型。
            control: 按键名。
            state: 按下状态。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("set", "clear", "clear_all", "status"):
            return False, f"无效的 action: {action!r}，应为 'set'/'clear'/'clear_all'/'status'"

        control_norm = (control or "").strip().lower()
        if action_norm in ("set", "clear"):
            if control_norm not in _VALID_CONTROLS:
                return False, f"无效的 control: {control!r}，应为 {'/'.join(_VALID_CONTROLS)}"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"action": action_norm}
        if control_norm:
            args["control"] = control_norm
        if action_norm == "set":
            args["state"] = bool(state)

        result = await bridge_service.call_rpc("set_controls", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"按键控制失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
