"""看向工具。

提供给 LLM 的 Tool，用于让 bot 看向指定位置（转动视角）。
底层通过 bridge 的 ``look_at`` RPC（由
``server/src/tools/look_at.ts`` 实现），调用 mineflayer 的
``lookAt`` API。

工具语义：
- 按 ``target`` 实体（名称/类型/id）看向实体，或按相对坐标看向偏移方向。
- 相对坐标的语义：{x: 5, y: 0, z: 0} 表示看向右方 5 格处。

工作流约定：
1. 交互（挖掘/放置/激活）前可先看向目标，提高成功率。
2. 与玩家对话时看向玩家实体。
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


class LookAtTool(BaseTool):
    """让 MC bot 看向指定位置。"""

    name: str = "look_at"
    description: str = (
        "让 MC bot 看向指定位置（转动视角）。\n\n"
        "【参数】\n"
        "- target：实体名称/类型/id（如 'TestPlayer_7770'、'cow'），看向该实体。\n"
        "- x, y, z：相对坐标偏移（看向 bot 当前位置 + 偏移处）。\n"
        "  例如 {x: 5, y: 0, z: 0} 表示看向右方 5 格。\n"
        "- force：是否立即转头，默认 true。\n\n"
        "【使用时机】\n"
        "- 挖掘/放置/激活方块前调整朝向。\n"
        "- 与玩家交流时看向对方（更自然）。\n\n"
        "【决策规则】\n"
        "1. target 与 x/y/z 至少提供一个；target 优先。\n"
        "2. 相对坐标是偏移，不是绝对坐标；想看绝对坐标先 get_status 获取位置。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        target: Annotated[str, "实体名称/类型/id，看向该实体（优先）"] = "",
        x: Annotated[float, "相对 x 偏移"] = 0.0,
        y: Annotated[float, "相对 y 偏移"] = 0.0,
        z: Annotated[float, "相对 z 偏移"] = 0.0,
        force: Annotated[bool, "是否立即转头，默认 true"] = True,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行看向操作。

        Args:
            target: 目标实体。
            x/y/z: 相对偏移。
            force: 是否立即。

        Returns:
            (是否成功, 结果)。
        """
        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"force": bool(force)}
        target_norm = (target or "").strip()
        if target_norm:
            # 支持纯数字 id
            if target_norm.isdigit():
                args["id"] = int(target_norm)
            else:
                args["target"] = target_norm
        else:
            for name, val in (("x", x), ("y", y), ("z", z)):
                try:
                    args[name] = float(val)
                except (TypeError, ValueError):
                    return False, f"无效的 {name} 坐标: {val!r}"

        result = await bridge_service.call_rpc("look_at", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"看向失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
