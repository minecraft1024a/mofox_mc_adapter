"""激活方块工具。

提供给 LLM 的 Tool，用于让 bot 右键激活指定方块：开门/关门、按按钮、
拉拉杆、打开箱子/熔炉/工作台、使用床/耕地等。
底层通过 bridge 的 ``activate_block`` RPC（由
``server/src/tools/activate_block.ts`` 实现），调用 mineflayer 的
``activateBlock`` API。

工具语义：
- 右键点击指定坐标的方块（对应玩家右键行为）。
- 打开容器类方块后，可用 container_action 查看/移动物品。

工作流约定：
1. 用 get_surroundings 找到目标方块坐标（或让用户提供）。
2. 方块需在约 4 格交互距离内；过远先 goto_position 靠近。
3. 调用本工具右键方块。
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


class ActivateBlockTool(BaseTool):
    """让 MC bot 右键激活指定方块。"""

    name: str = "activate_block"
    description: str = (
        "让 MC bot 右键激活指定坐标的方块（开门/按按钮/拉拉杆/开箱子/开熔炉/"
        "开工作台/使用床等）。\n\n"
        "【参数】\n"
        "- x, y, z：目标方块坐标。\n\n"
        "【使用时机】\n"
        "- 用户说「打开那扇门」「按下按钮」「拉拉杆」「打开箱子」「打开工作台」等。\n"
        "- 打开容器后可用 container_action 查看/移动物品。\n\n"
        "【决策规则】\n"
        "1. 坐标来自 get_surroundings 或用户提供，不要凭空猜测。\n"
        "2. 方块需在约 4 格交互距离内；过远先 goto_position 靠近。\n"
        "3. 门/箱子等方块需要附近没有阻挡物。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        x: Annotated[float, "方块 x 坐标"] = 0.0,
        y: Annotated[float, "方块 y 坐标"] = 0.0,
        z: Annotated[float, "方块 z 坐标"] = 0.0,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行右键激活方块。

        Args:
            x/y/z: 方块坐标。

        Returns:
            (是否成功, 结果)。
        """
        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {}
        for name, val in (("x", x), ("y", y), ("z", z)):
            try:
                args[name] = int(val)
            except (TypeError, ValueError):
                return False, f"无效的 {name} 坐标: {val!r}"

        result = await bridge_service.call_rpc("activate_block", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"激活方块失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
