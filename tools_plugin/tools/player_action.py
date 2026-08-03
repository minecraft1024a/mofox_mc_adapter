"""鞘翅、绝对视角、快捷栏和告示牌玩家动作工具。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc

_VALID_ACTIONS = ("status", "look", "select_hotbar", "elytra_fly", "update_sign")


class PlayerActionTool(BaseTool):
    """执行未归入方块或实体工具的玩家原生动作。"""

    name: str = "player_action"
    description: str = (
        "玩家动作：status 查询视角/快捷栏/按键；look 按弧度设置绝对 yaw/pitch；"
        "select_hotbar 选择 0-8 快捷栏；elytra_fly 起飞；update_sign 写告示牌正面或"
        "背面。普通移动用 goto_position/set_controls，长矛蓄力和释放用 use_item。"
    )
    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[str, "status/look/select_hotbar/elytra_fly/update_sign"] = "status",
        yaw: Annotated[float | None, "look 的 yaw 弧度"] = None,
        pitch: Annotated[float | None, "look 的 pitch 弧度"] = None,
        force: Annotated[bool, "是否立即转向"] = True,
        slot: Annotated[int | None, "快捷栏槽位 0-8"] = None,
        x: Annotated[int | None, "告示牌 x"] = None,
        y: Annotated[int | None, "告示牌 y"] = None,
        z: Annotated[int | None, "告示牌 z"] = None,
        text: Annotated[str, "告示牌文本"] = "",
        back: Annotated[bool, "是否写背面"] = False,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行玩家动作。"""
        action_norm = action.strip().lower()
        if action_norm not in _VALID_ACTIONS:
            return False, f"无效 action，应为 {'/'.join(_VALID_ACTIONS)}"
        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "look":
            if yaw is None or pitch is None:
                return False, "look 需要 yaw 和 pitch"
            args.update(yaw=yaw, pitch=pitch, force=force)
        elif action_norm == "select_hotbar":
            if slot is None:
                return False, "select_hotbar 需要 slot"
            args["slot"] = slot
        elif action_norm == "update_sign":
            if x is None or y is None or z is None:
                return False, "update_sign 需要 x/y/z"
            args.update(x=x, y=y, z=z, text=text, back=back)
        return await call_bridge_rpc("player_action", args, "玩家动作失败")