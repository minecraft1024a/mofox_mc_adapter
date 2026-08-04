"""读取最近聊天缓冲工具。

提供给 LLM 的 Tool，用于让 bot 查询 bridge 端维护的最近聊天/系统消息缓冲。
底层通过 bridge 的 ``get_recent_chat`` RPC（由
``server/src/tools/get_recent_chat.ts`` 实现），读取 MCBot 的环形缓冲数组。

工具语义：
- 返回最近 N 条 chat / whisper / system / self 消息（默认 20，最大 50）。
- 缓冲在 bridge 端维护，bot 重连后清空，不持久化。

用途：让 LLM 在生成回复时能引用最近附近玩家说的话或系统事件，
实现"记得刚才发生了什么"。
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


class GetRecentChatTool(BaseTool):
    """读取 MC bot 最近收到的聊天/系统消息。"""

    name: str = "get_recent_chat"
    description: str = (
        "读取 MC bot 最近收到的聊天/系统消息缓冲。\n\n"
        "【参数】\n"
        "- limit：返回条数，默认 20，最大 50。\n\n"
        "【返回】\n"
        "- messages：消息列表，每条含 kind(chat/whisper/system/self)、"
        "from、message、timestamp。\n\n"
        "【使用时机】\n"
        "- 需要回忆最近附近玩家说了什么、谁加入/离开了游戏。\n"
        "- 生成回复前确认上下文，避免答非所问。\n\n"
        "【注意】\n"
        "- 缓冲在 bridge 端维护，bot 重连后清空。\n"
        "- self 类型是 bot 自己发出的消息（send_chat / whisper）。\n"
        "- system 类型是玩家加入/离开等系统消息。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        limit: Annotated[int, "返回条数，默认 20，最大 50"] = 20,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """读取最近聊天缓冲。

        Args:
            limit: 返回条数。

        Returns:
            (是否成功, 结果)。
        """
        n = max(1, min(int(limit or 20), 50))

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        result = await bridge_service.call_rpc("get_recent_chat", {"limit": n})
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"读取最近聊天失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
