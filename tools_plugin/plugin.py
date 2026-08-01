"""MC Tools 插件入口。

注册一系列 Minecraft 平台专属工具组件（BaseTool 子类）：

- FollowPlayerTool：让 bot 跟随指定玩家，受 ``tools.follow_player.enabled``
  开关控制；总开关 ``tools.enabled`` 关闭后所有工具都不注册。
- GetStatusTool：查询 bot 当前状态（生命/饥饿/位置/经验等）。
- ViewInventoryTool：查看背包、装备、手持物品。
- GetSurroundingsTool：查看周围方块与实体。
- BreakBlockTool：破坏指定坐标方块。
- GotoPositionTool：寻路到指定坐标。
- CraftItemTool：合成指定物品。

所有工具均通过 ``mc_adapter`` 插件暴露的 ``MCBridgeService`` 调用 bridge
RPC，因此**强依赖** ``mc_adapter`` 插件（适配器 + 服务）已加载并就绪。
本插件不在 ``dependent_components`` 中声明硬依赖（声明后会无法独立卸载
``mc_adapter``），而是在工具执行时通过 ``service_api.get_service`` 软查找
``mc_adapter:service:mc_bridge``，未就绪时返回友好错误。

工具开关的语义：
- bridge 端 RPC 总是注册（``server/src/tools/index.ts`` 无开关）；
- Python 端通过 ``tools`` 配置决定是否以 BaseTool 形式暴露给 LLM。
  关闭工具后 ``MCBridgeService.call_rpc`` 仍可被代码直接调用。
"""

from __future__ import annotations

from typing import cast

from src.app.plugin_system.base import BasePlugin, register_plugin
from src.kernel.logger import get_logger

from .config import MCToolsConfig
from .tools import (
    BreakBlockTool,
    CraftItemTool,
    FollowPlayerTool,
    GetStatusTool,
    GetSurroundingsTool,
    GotoPositionTool,
    ViewInventoryTool,
)

logger = get_logger("mc_tools")


@register_plugin
class MCToolsPlugin(BasePlugin):
    """Minecraft 工具插件。

    一组 MC 平台专属工具，所有工具 ``associated_platforms = ["minecraft"]``，
    仅在 MC 平台聊天流中可用。强依赖 ``mc_adapter`` 插件已加载（adapter + service），
    但不在 ``dependent_components`` 中声明硬依赖，而是通过 ``service_api`` 软查找。
    """

    plugin_name: str = "mc_tools"
    plugin_description: str = (
        "Minecraft 平台工具集：跟随玩家、获取状态、查看背包、查看周围、"
        "破坏方块、前往坐标、合成物品。强依赖 mc_adapter 插件已加载。"
    )
    plugin_version: str = "1.0.0"
    plugin_author: str = "MoFox Team"

    configs: list[type] = [MCToolsConfig]
    dependent_components: list[str] = []

    def get_components(self) -> list[type]:
        """返回插件组件类。

        - 各工具受 ``tools.enabled`` 总开关与对应分项开关双重控制：
          - 总开关关闭 → 所有工具都不注册。
          - 分项开关关闭 → 仅对应工具不注册。
        - 关闭后 bridge RPC 仍可被代码直接调用，开关仅决定是否暴露给 LLM。
        """
        components: list[type] = []
        config = cast(MCToolsConfig, self.config) if self.config else None
        if config is None or not config.plugin.enabled:
            return components
        if config is None or not config.tools.enabled:
            return components

        if config.tools.follow_player.enabled:
            components.append(FollowPlayerTool)
        if config.tools.get_status.enabled:
            components.append(GetStatusTool)
        if config.tools.view_inventory.enabled:
            components.append(ViewInventoryTool)
        if config.tools.get_surroundings.enabled:
            components.append(GetSurroundingsTool)
        if config.tools.break_block.enabled:
            components.append(BreakBlockTool)
        if config.tools.goto_position.enabled:
            components.append(GotoPositionTool)
        if config.tools.craft_item.enabled:
            components.append(CraftItemTool)
        return components

    async def on_plugin_loaded(self) -> None:
        """插件加载完成。"""
        components_str = ""
        config = cast(MCToolsConfig, self.config) if self.config else None
        if config is not None and config.plugin.enabled and config.tools.enabled:
            enabled_list: list[str] = []
            if config.tools.follow_player.enabled:
                enabled_list.append("follow_player")
            if config.tools.get_status.enabled:
                enabled_list.append("get_status")
            if config.tools.view_inventory.enabled:
                enabled_list.append("view_inventory")
            if config.tools.get_surroundings.enabled:
                enabled_list.append("get_surroundings")
            if config.tools.break_block.enabled:
                enabled_list.append("break_block")
            if config.tools.goto_position.enabled:
                enabled_list.append("goto_position")
            if config.tools.craft_item.enabled:
                enabled_list.append("craft_item")
            components_str = ", tools=" + ",".join(enabled_list) if enabled_list else ""
        logger.info(f"mc_tools 插件已加载{components_str}")

    async def on_plugin_unloaded(self) -> None:
        """插件卸载。"""
        logger.info("mc_tools 插件已卸载")
