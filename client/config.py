"""MC Adapter 配置定义。

配置分五个节：
- plugin：适配器启用开关与配置版本。
- bot：Bot 在 MC 中的身份信息（用户名/昵称），用于核心 bot_info 与消息 sender。
- bridge：与 Node.js bridge 进程的 WebSocket 连接信息。
- features：v1 行为开关，后续可扩展（如系统消息是否注入到聊天流）。
- tools：工具层开关。每个工具对应一个 bridge RPC method，Python 端以
  BaseTool 组件形式暴露给 LLM。``tools.enabled`` 是总开关，关闭后所有
  工具都不会注册到 LLM（即便分项开关开启）；每个工具子节另有独立开关
  ``enabled`` 用于单独控制。bridge 端的 RPC 总是注册，开关仅在 Python
  端控制是否暴露给 LLM。
"""

from __future__ import annotations

from typing import ClassVar

from src.core.components.base.config import BaseConfig, Field, SectionBase, config_section


class MCAdapterConfig(BaseConfig):
    """Minecraft 适配器配置。"""

    config_name: ClassVar[str] = "config"
    config_description: ClassVar[str] = "Minecraft mineflayer bridge 适配器配置"

    @config_section("plugin", title="插件设置", tag="plugin")
    class PluginSection(SectionBase):
        """插件基本配置。"""

        enabled: bool = Field(
            default=True,
            description="是否启用 MC 适配器",
            label="启用适配器",
            tag="plugin",
        )
        config_version: str = Field(
            default="1.0.0",
            description="配置文件版本",
            label="配置版本",
            disabled=True,
            tag="general",
        )

    @config_section("bot", title="Bot 配置", tag="user")
    class BotSection(SectionBase):
        """Bot 身份配置。

        username 应与 bridge 端 config.minecraft.username 保持一致，
        否则核心 bot_info 与实际进服账号不符。
        """

        username: str = Field(
            default="MoFox_Bot",
            description="Bot 在 MC 中的用户名（须与 bridge 配置一致）",
            label="Bot 用户名",
            placeholder="MoFox_Bot",
            tag="user",
        )
        nickname: str = Field(
            default="MoFox_Bot",
            description="Bot 的展示昵称，用于消息 sender_name",
            label="Bot 昵称",
            placeholder="MoFox_Bot",
            tag="user",
        )

    @config_section("bridge", title="Bridge 连接", tag="network")
    class BridgeSection(SectionBase):
        """与 Node.js bridge 的 WebSocket 连接配置。"""

        host: str = Field(
            default="127.0.0.1",
            description="bridge WebSocket 监听地址",
            label="Bridge 地址",
            placeholder="127.0.0.1",
            tag="network",
        )
        port: int = Field(
            default=8097,
            description="bridge WebSocket 监听端口",
            label="Bridge 端口",
            ge=1,
            le=65535,
            tag="network",
        )
        path: str = Field(
            default="/mc",
            description="bridge WebSocket 路径（须与 bridge 配置一致，留空则不限制）",
            label="WebSocket 路径",
            placeholder="/mc",
            tag="network",
        )
        secret: str = Field(
            default="",
            description="bridge 鉴权令牌（可选，留空表示不鉴权）",
            label="鉴权令牌",
            input_type="password",
            placeholder="可选，留空表示不鉴权",
            tag="security",
        )
        reconnect_interval: float = Field(
            default=5.0,
            description="WebSocket 断线重连间隔（秒）",
            label="重连间隔",
            ge=1.0,
            le=60.0,
            step=1.0,
            input_type="slider",
            tag="network",
        )
        rpc_timeout: float = Field(
            default=30.0,
            description="调用 bridge RPC 的默认超时时间（秒）",
            label="RPC 超时",
            ge=1.0,
            le=120.0,
            step=1.0,
            input_type="slider",
            tag="network",
        )

    @config_section("features", title="功能特性", tag="general")
    class FeaturesSection(SectionBase):
        """v1 功能开关。"""

        forward_system_messages: bool = Field(
            default=True,
            description="是否将玩家加入/离开等系统消息作为聊天上下文注入核心",
            label="转发系统消息",
            tag="general",
        )
        forward_whisper_as_chat: bool = Field(
            default=True,
            description="是否将私聊（whisper）作为普通聊天处理",
            label="私聊作为聊天",
            tag="general",
        )
        forward_death_messages: bool = Field(
            default=True,
            description=(
                "是否将 bot 死亡事件转化为文字（如 '你被xxx杀死了'）注入聊天流，"
                "让核心/AI 感知 bot 死亡；关闭后仅触发事件，不注入聊天流"
            ),
            label="转发死亡消息",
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

        bridge 端 RPC 的注册不受本节影响——``MCBridgeService`` 的具名方法
        始终可被代码直接调用，本节仅决定是否暴露给 LLM 自动调用。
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
            """跟随玩家工具开关。

            开启后注册 ``FollowPlayerTool``，LLM 可调用此工具让 bot
            跟随指定玩家。bridge 端 ``follow_player`` RPC 始终可用，
            本开关仅控制是否以 BaseTool 形式暴露给 LLM。
            """

            enabled: bool = Field(
                default=True,
                description="是否将跟随玩家工具暴露给 LLM",
                label="启用跟随玩家工具",
                tag="tool",
            )

        follow_player: FollowPlayerSection = Field(default_factory=FollowPlayerSection)

    plugin: PluginSection = Field(default_factory=PluginSection)
    bot: BotSection = Field(default_factory=BotSection)
    bridge: BridgeSection = Field(default_factory=BridgeSection)
    features: FeaturesSection = Field(default_factory=FeaturesSection)
    tools: ToolsSection = Field(default_factory=ToolsSection)
