"""MC Chatter 插件入口。

注册 Minecraft 平台专属的聊天器组件：

- :class:`MCChatter`：``associated_platforms=["minecraft"]`` 的聊天器，复用
  NDFC :class:`ConversationSession` 主会话逻辑，每轮循环顶部把当前区块快照
  刷新为 stream 私有 ``actor`` reminder，NDFC ``create_request(with_reminder='actor')``
  时自动拾取。
- :class:`MCSendTextAction`：MC 平台的 ``send_text`` action，通过
  :func:`send_api.send_text` 发送纯文本（走适配器出站路径）。
- :class:`MCPreprocessBypassHandler`：订阅 ``neo_default_chatter:preprocess``，
  检测到 MC 平台时直接放行，跳过概率门与 sub_agent 判定。

依赖关系：

- **强依赖** ``mc_adapter`` 插件已加载（``MCBridgeService`` 用于拉取区块上下文），
  但不在 ``dependent_components`` 中声明硬依赖，而是通过 ``service_api`` 软查找。
- **强依赖** ``neo_default_chatter`` 插件已加载（``NeoChatterService`` 提供
  :class:`ConversationSession` 工厂），同样软查找，未就绪时 chatter 产出
  :class:`Failure` 退出。
- NDFC 的 16 个 Tier II 默认 handler 与 ``PrivateChatBypassHandler`` /
  ``ProbabilityBypassHandler`` / ``SubAgentDecisionHandler`` 仍由 NDFC 插件
  自身注册；本插件的 :class:`MCPreprocessBypassHandler` 以 ``weight=3`` 先于
  它们执行，MC 平台消息被直接放行，其他平台不受影响。
"""

from __future__ import annotations

from typing import cast

from src.app.plugin_system.base import BasePlugin, register_plugin
from src.kernel.logger import get_logger

from .components.actions import MCSendTextAction
from .components.chatter import MCChatter
from .components.event_handlers import MCPreprocessBypassHandler
from .config import MCChatterConfig

logger = get_logger("mc_chatter")


@register_plugin
class MCChatterPlugin(BasePlugin):
    """Minecraft 专属聊天器插件。

    把原 ``mc_tools`` 的区块上下文注入器独立成完整聊天器：复用 NDFC 会话
    逻辑，每轮自动注入区块上下文 system reminder，并重新实现 ``send_text``
    走 send_api 通用出站通道。仅在 minecraft 平台聊天流可用。
    """

    plugin_name: str = "mc_chatter"
    plugin_description: str = (
        "Minecraft 专属聊天器：复用 NDFC 会话逻辑，每轮自动注入区块上下文 "
        "system reminder；重新实现 send_text 走 send_api；预处理自动放行 MC 平台消息。"
        "强依赖 mc_adapter 与 neo_default_chatter 插件已加载。"
    )
    plugin_version: str = "1.0.0"
    plugin_author: str = "MoFox Team"

    configs: list[type] = [MCChatterConfig]
    dependent_components: list[str] = []

    def get_components(self) -> list[type]:
        """返回插件组件类。

        - 总开关 ``plugin.enabled`` 关闭后所有组件都不注册。
        - ``context.enabled`` 仅控制区块上下文 reminder 是否刷新，不影响
          chatter / action / handler 的注册（关闭后 chatter 仍可用，只是
          不注入区块上下文）。
        """
        components: list[type] = []
        config = cast(MCChatterConfig, self.config) if self.config else None
        if config is None or not config.plugin.enabled:
            return components

        components.append(MCChatter)
        components.append(MCSendTextAction)
        components.append(MCPreprocessBypassHandler)
        return components

    async def on_plugin_loaded(self) -> None:
        """插件加载完成。"""
        config = cast(MCChatterConfig, self.config) if self.config else None
        context_status = "enabled" if (config and config.context.enabled) else "disabled"
        logger.info(
            f"mc_chatter 插件已加载（chatter=mc_chatter, send_text=send_text, "
            f"handler=mc_preprocess_bypass, chunk_context={context_status}）"
        )

    async def on_plugin_unloaded(self) -> None:
        """插件卸载。"""
        logger.info("mc_chatter 插件已卸载")
