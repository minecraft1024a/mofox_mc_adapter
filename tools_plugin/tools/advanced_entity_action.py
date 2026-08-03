"""实体精确交互、实体放置和载具控制工具。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc

_VALID_ACTIONS = ("activate_at", "place_entity", "vehicle_move", "vehicle_status")


class AdvancedEntityActionTool(BaseTool):
    """执行普通实体右键之外的进阶实体操作。"""

    name: str = "advanced_entity_action"
    description: str = (
        "补充 interact_entity 未覆盖的动作：activate_at 在实体精确世界坐标右键；"
        "place_entity 在参考方块表面放置船、盔甲架等实体物品；vehicle_move 控制已骑"
        "载具；vehicle_status 查询骑乘状态。喂食、剪毛、挤奶、驯服、上鞍、骑乘、"
        "硫磺史莱姆和鹦鹉螺的一般交互仍优先用 interact_entity。"
    )
    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str,
            "activate_at/place_entity/vehicle_move/vehicle_status",
        ] = "vehicle_status",
        id: Annotated[int | None, "activate_at 的实体 id"] = None,
        target: Annotated[str, "activate_at 的实体名称"] = "",
        x: Annotated[float | None, "交互点或参考方块 x"] = None,
        y: Annotated[float | None, "交互点或参考方块 y"] = None,
        z: Annotated[float | None, "交互点或参考方块 z"] = None,
        face_x: Annotated[float, "place_entity 方块面 x，默认 0"] = 0.0,
        face_y: Annotated[float, "place_entity 方块面 y，默认 1"] = 1.0,
        face_z: Annotated[float, "place_entity 方块面 z，默认 0"] = 0.0,
        left: Annotated[float, "vehicle_move 左右轴，-1 到 1"] = 0.0,
        forward: Annotated[float, "vehicle_move 前后轴，-1 到 1"] = 0.0,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行实体进阶操作。"""
        action_norm = action.strip().lower()
        if action_norm not in _VALID_ACTIONS:
            return False, f"无效 action，应为 {'/'.join(_VALID_ACTIONS)}"
        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "activate_at":
            if id is None and not target.strip():
                return False, "activate_at 需要 id 或 target"
            if id is not None:
                args["id"] = id
            if target.strip():
                args["target"] = target.strip()
            for key, value in (("x", x), ("y", y), ("z", z)):
                if value is not None:
                    args[key] = value
        elif action_norm == "place_entity":
            if x is None or y is None or z is None:
                return False, "place_entity 需要 x/y/z 参考方块坐标"
            args.update(x=x, y=y, z=z, face_x=face_x, face_y=face_y, face_z=face_z)
        elif action_norm == "vehicle_move":
            args.update(left=left, forward=forward)
        return await call_bridge_rpc("advanced_entity_action", args, "实体进阶操作失败")