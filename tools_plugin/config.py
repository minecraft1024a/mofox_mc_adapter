"""MC Tools 配置定义。

配置分两个节：
- plugin：插件启用开关与配置版本。
- tools：工具层开关。每个工具对应一个 bridge RPC method，Python 端以
  BaseTool 组件形式暴露给 LLM。``tools.enabled`` 是总开关，关闭后所有
  工具都不会注册到 LLM（即便分项开关开启）；每个工具子节另有独立开关
  ``enabled`` 用于单独控制。bridge 端的 RPC 总是注册，开关仅在 Python
  端控制是否暴露给 LLM。

平台约束：
- 所有工具类 ``associated_platforms = ["minecraft"]``，仅 MC 平台聊天流可用。
- 本插件**强依赖** ``mc_adapter`` 插件已加载并就绪；否则所有工具调用
  会返回 "MC bridge 服务未就绪" 错误。
"""

from __future__ import annotations

from typing import ClassVar

from src.core.components.base.config import BaseConfig, Field, SectionBase, config_section


class MCToolsConfig(BaseConfig):
    """Minecraft 工具插件配置。"""

    name: ClassVar[str] = "config"
    description: ClassVar[str] = "Minecraft 工具插件配置"

    @config_section("plugin", title="插件设置", tag="plugin")
    class PluginSection(SectionBase):
        """插件基本配置。"""

        enabled: bool = Field(
            default=True,
            description="是否启用 MC 工具插件",
            label="启用插件",
            tag="plugin",
        )
        config_version: str = Field(
            default="1.0.0",
            description="配置文件版本",
            label="配置版本",
            disabled=True,
            tag="general",
        )

    @config_section("tools", title="工具开关", tag="tool")
    class ToolsSection(SectionBase):
        """工具层开关。

        每个工具对应一个 bridge RPC method（bridge 端总是注册），
        Python 端以 BaseTool 组件形式暴露给 LLM。本节控制是否将
        工具注册到 LLM tool 调度器：

        - ``enabled`` 为总开关：关闭后所有工具都不注册（即便分项开关开启）。
        - 各工具子节另有独立开关，用于单独控制。

        bridge 端 RPC 的注册不受本节影响——``MCBridgeService.call_rpc``
        始终可被代码直接调用，本节仅决定是否暴露给 LLM 自动调用。

        所有工具 ``associated_platforms = ["minecraft"]``，
        仅在 MC 平台聊天流中可用。
        """

        enabled: bool = Field(
            default=True,
            description=(
                "工具总开关：关闭后所有 MC 工具都不会注册到 LLM。"
                "bridge 端 RPC 仍可被代码直接调用，仅影响 LLM 自动调用"
            ),
            label="启用工具",
            tag="tool",
        )

        @config_section("follow_player", title="跟随玩家", tag="tool")
        class FollowPlayerSection(SectionBase):
            """跟随玩家工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将跟随玩家工具暴露给 LLM",
                label="启用跟随玩家工具",
                tag="tool",
            )

        @config_section("get_status", title="获取状态", tag="tool")
        class GetStatusSection(SectionBase):
            """获取状态工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将获取状态工具暴露给 LLM",
                label="启用获取状态工具",
                tag="tool",
            )

        @config_section("view_inventory", title="查看背包", tag="tool")
        class ViewInventorySection(SectionBase):
            """查看背包装备工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将查看背包工具暴露给 LLM",
                label="启用查看背包工具",
                tag="tool",
            )

        @config_section("get_surroundings", title="查看周围", tag="tool")
        class GetSurroundingsSection(SectionBase):
            """查看周围方块与实体工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将查看周围工具暴露给 LLM",
                label="启用查看周围工具",
                tag="tool",
            )

        @config_section("break_block", title="破坏方块", tag="tool")
        class BreakBlockSection(SectionBase):
            """破坏方块工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将破坏方块工具暴露给 LLM",
                label="启用破坏方块工具",
                tag="tool",
            )

        @config_section("goto_position", title="前往坐标", tag="tool")
        class GotoPositionSection(SectionBase):
            """前往坐标工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将前往坐标工具暴露给 LLM",
                label="启用前往坐标工具",
                tag="tool",
            )

        @config_section("craft_item", title="合成物品", tag="tool")
        class CraftItemSection(SectionBase):
            """合成物品工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将合成物品工具暴露给 LLM",
                label="启用合成物品工具",
                tag="tool",
            )

        follow_player: FollowPlayerSection = Field(default_factory=FollowPlayerSection)
        get_status: GetStatusSection = Field(default_factory=GetStatusSection)
        view_inventory: ViewInventorySection = Field(default_factory=ViewInventorySection)
        get_surroundings: GetSurroundingsSection = Field(default_factory=GetSurroundingsSection)
        break_block: BreakBlockSection = Field(default_factory=BreakBlockSection)
        goto_position: GotoPositionSection = Field(default_factory=GotoPositionSection)
        craft_item: CraftItemSection = Field(default_factory=CraftItemSection)

    plugin: PluginSection = Field(default_factory=PluginSection)
    tools: ToolsSection = Field(default_factory=ToolsSection)
