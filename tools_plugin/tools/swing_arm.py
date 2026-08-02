"""挥动手臂工具。

提供给 LLM 的 Tool，用于让 bot 挥动手臂（动作展示，不攻击）。
底层通过 bridge 的 ``swing_arm`` RPC（由
``server/src/tools/swing_arm.ts`` 实现），调用 mineflayer 的
``swingArm`` API。

工具语义：
- 让 bot 挥动主手/副手手臂一次（纯客户端动作，服务器和其他玩家可见）。
- 用于打招呼、确认操作等社交/展示场景。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated

from src.app.plugin_system.api import service_api
from src.app.plugin_system.base import BaseTool
from src.kernel.logger import get_logger

if TYPE_CHECKING:
    from mc_adapter.bridge_service import MCBridgeService

logger = get_logger("mc_tools")

_BRIDGE_SERVICE_SIGNATURE = "mc_adapter:service:mc_bridge"


class SwingArmTool(BaseTool):
    """让 MC bot 挥动手臂（动作展示）。"""

    name: str = "swing_arm"
    description: str = (
        "让 MC bot 挥动手臂一次（动作展示，不攻击）。\n\n"
        "【参数】\n"
        "- hand：挥动哪只手，'right'（默认）/ 'left'。\n\n"
        "【使用时机】\n"
        "- 用户说「挥挥手」「打个招呼」等社交场景。\n"
        "- 动作确认/庆祝场景。\n\n"
        "【决策规则】\n"
        "1. 纯动作展示，无游戏内效果（不造成伤害）。\n"
        "2. 攻击请用 attack_entity 工具。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        hand: Annotated[str, "挥动的手：'right'（默认）/ 'left'"] = "right",
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行挥动手臂。

        Args:
            hand: 手。

        Returns:
            (是否成功, 结果)。
        """
        hand_norm = (hand or "right").strip().lower()
        if hand_norm not in ("right", "left"):
            return False, f"无效的 hand: {hand!r}，应为 'right'/'left'"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        result = await bridge_service.call_rpc("swing_arm", {"hand": hand_norm})
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"挥动手臂失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
