"""MC Chatter 配置定义。

配置分两个节：

- ``plugin``：插件启用开关与配置版本。
- ``context``：每次聊天器触发时拉取的区块上下文快照参数（从 mc_tools
  的 ``context`` 节迁入，语义保持一致：bridge ``get_chunk_context`` RPC
  的入参 + 超时）。

``send_text`` action 直接走 :func:`send_api.send_text` 通用出站通道，
无需额外配置项。

设计要点：

- 本插件**强依赖** ``mc_adapter`` 已加载（``MCBridgeService`` 用于拉取
  区块上下文与发送聊天），但不在 ``dependent_components`` 中声明硬依赖，
  而是通过 ``service_api.get_service`` 软查找，未就绪时友好降级。
- 区块上下文以 ``system reminder`` 形式注入：本插件按 stream_id 写入
  ``stream:{stream_id}:actor`` 私有 bucket，NDFC chatter 通过
  ``create_request(with_reminder="actor")`` 自动拾取，无需修改会话逻辑。
"""

from __future__ import annotations

from typing import ClassVar

from src.app.plugin_system.base import BaseConfig, Field, SectionBase, config_section


class MCChatterConfig(BaseConfig):
    """Minecraft 专属聊天器配置。"""

    name: ClassVar[str] = "config"
    description: ClassVar[str] = "Minecraft 专属聊天器配置"

    @config_section("plugin", title="插件设置", tag="plugin")
    class PluginSection(SectionBase):
        """插件基本配置。"""

        enabled: bool = Field(
            default=True,
            description="是否启用 MC 专属聊天器插件",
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

    @config_section("context", title="区块上下文", tag="context")
    class ContextSection(SectionBase):
        """每次聊天器触发时拉取的当前区块快照配置。

        本节参数透传给 bridge 的 ``get_chunk_context`` RPC。语义与原
        ``mc_tools.context`` 节一致，仅迁移了归属插件。
        """

        enabled: bool = Field(
            default=True,
            description=(
                "是否在每次聊天器触发时把 bot 当前区块摘要刷新为 stream 私有 "
                "system reminder（NDFC create_request(with_reminder='actor') "
                "自动拾取）"
            ),
            label="启用区块上下文",
            tag="context",
        )
        cache_ttl_seconds: float = Field(
            default=5.0,
            description="同一区块方块扫描的缓存秒数；坐标和实体仍每次实时读取",
            label="方块扫描缓存秒数",
            tag="context",
        )
        max_block_types: int = Field(
            default=16,
            description="每次上下文最多列出的主要方块种类数",
            label="主要方块种类上限",
            tag="context",
        )
        max_notable_blocks: int = Field(
            default=16,
            description="每次上下文最多列出的最近资源或设施种类数",
            label="显著方块上限",
            tag="context",
        )
        rpc_timeout_seconds: float = Field(
            default=8.0,
            description="读取区块上下文 RPC 的超时秒数；失败时不阻断会话",
            label="读取超时秒数",
            tag="context",
        )
        structure_scan_radius_chunks: int = Field(
            default=4,
            description="原版结构附近扫描半径（区块）；需要配置 bridge 的 minecraft.world_path",
            label="结构扫描半径（区块）",
            tag="context",
        )

    plugin: PluginSection = Field(default_factory=PluginSection)
    context: ContextSection = Field(default_factory=ContextSection)
