"""MC Adapter 插件入口。

注册 MCAdapter（适配器组件）、MCBridgeService（服务组件）以及条件注册的
工具组件（BaseTool 子类）：
- MCAdapter：通过 WebSocket 连接 Node.js bridge，将 MC 聊天桥接进核心。
- MCBridgeService：封装 adapter_command 通道，对外暴露 send_chat/get_status/
  ping/call_rpc/follow_player，为 Tool/Action 调用 bridge 能力提供稳定接口。
- FollowPlayerTool：让 bot 跟随指定玩家，受 ``tools.follow_player.enabled``
  开关控制；总开关 ``tools.enabled`` 关闭后所有工具都不注册。

工具开关的语义：
- bridge 端 RPC 总是注册（``server/src/tools/index.ts`` 无开关）；
- Python 端通过 ``tools`` 配置决定是否以 BaseTool 形式暴露给 LLM。
  关闭工具后 ``MCBridgeService`` 的具名方法仍可被代码直接调用。
"""

from __future__ import annotations

from typing import cast

from src.app.plugin_system.base import BasePlugin, register_plugin
from src.kernel.logger import get_logger

from .adapter import MCAdapter
from .bridge_service import MCBridgeService
from .config import MCAdapterConfig
from .tools import FollowPlayerTool

logger = get_logger("mc_adapter")


@register_plugin
class MCAdapterPlugin(BasePlugin):
    """Minecraft mineflayer bridge 适配器插件。"""

    plugin_name: str = "mc_adapter"
    plugin_description: str = (
        "基于 mineflayer bridge 的 Minecraft 平台适配器，支持加入游戏与聊天收发，"
        "并通过 MCBridgeService 暴露 RPC 通道供后续工具调用扩展。"
    )
    plugin_version: str = "1.0.0"
    plugin_author: str = "MoFox Team"

    configs: list[type] = [MCAdapterConfig]
    dependent_components: list[str] = []

    def get_components(self) -> list[type]:
        """返回插件组件类。

        - 适配器与服务受 ``plugin.enabled`` 控制：禁用时整个插件不提供组件。
        - 工具（FollowPlayerTool）受 ``tools.enabled`` 总开关与
          ``tools.follow_player.enabled`` 分项开关双重控制：
            - 总开关关闭 → 所有工具都不注册。
            - 分项开关关闭 → 仅对应工具不注册。
          关闭后 bridge RPC 仍可被代码直接调用，开关仅决定是否暴露给 LLM。
        """
        components: list[type] = []
        config = cast(MCAdapterConfig, self.config) if self.config else None
        if config is None or config.plugin.enabled:
            components.append(MCAdapter)
            components.append(MCBridgeService)
            # 条件注册工具：仅在总开关与分项开关均开启时挂入组件表。
            if config is not None and config.tools.enabled and config.tools.follow_player.enabled:
                components.append(FollowPlayerTool)
        return components

    async def on_plugin_loaded(self) -> None:
        """插件加载完成。"""
        components_str = "adapter=mc_adapter, service=mc_bridge"
        config = cast(MCAdapterConfig, self.config) if self.config else None
        if config is not None and config.tools.enabled and config.tools.follow_player.enabled:
            components_str += ", tool=follow_player"
        logger.info(f"mc_adapter 插件已加载（{components_str}）")

    async def on_plugin_unloaded(self) -> None:
        """插件卸载。"""
        logger.info("mc_adapter 插件已卸载")
