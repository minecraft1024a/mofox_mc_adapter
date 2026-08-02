"""获取 bot 当前状态工具。

提供给 LLM 的 Tool，用于查询 bot 当前状态：在线/生命/饥饿/经验/位置/维度等。
底层通过 bridge 的 ``get_status`` RPC（由 ``server/src/index.ts`` 的 BASE_HANDLERS
直接实现）获取 mineflayer 的内部状态。

工具语义：
- 单次查询，无副作用。
- 用于"我现在在哪""血量多少""我还活着吗"等意图。
- 不修改任何状态，可频繁调用。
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


class GetStatusTool(BaseTool):
    """查询 MC bot 当前状态。

    返回结构化字典，包含 online/username/uuid/host/port/health/food/
    saturation/level/position/dimension/game_mode 等字段。
    """

    name: str = "get_status"
    description: str = (
        "查询 MC bot 当前状态（在线/生命/饥饿/位置/经验/维度/游戏模式等）。\n\n"
        "【使用时机】\n"
        "- 用户问「我在哪」「我现在在哪」「我的血量多少」「还活着吗」等。\n"
        "- 调用其他动作前需要先确认 bot 是否在线、当前位置是否合理。\n"
        "- bot 死亡重生后确认状态恢复情况。\n\n"
        "【返回字段】\n"
        "- online：是否在线\n"
        "- username/uuid：bot 身份\n"
        "- host/port：MC 服务器地址\n"
        "- health/food/saturation：生命/饥饿/饱食度\n"
        "- level：经验等级\n"
        "- position：{x, y, z} 当前坐标\n"
        "- dimension：当前维度\n"
        "- game_mode：游戏模式（survival/creative/adventure/spectator）"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """查询 bot 当前状态。

        Returns:
            (是否成功, 状态字典)。成功时 result 形如::

                {"online": true, "username": "...", "uuid": "...",
                 "host": "...", "port": 25565, "health": 20.0,
                 "food": 20, "saturation": 5.0, "level": 0,
                 "position": {"x": 0, "y": 64, "z": 0},
                 "dimension": "minecraft:overworld", "game_mode": "survival"}
        """
        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        result = await bridge_service.get_status()
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"查询状态失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
