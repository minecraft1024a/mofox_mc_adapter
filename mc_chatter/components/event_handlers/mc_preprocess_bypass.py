"""MC 平台预处理放行处理器。

订阅 ``neo_default_chatter:preprocess`` 事件，检测到当前聊天流是 MC 平台时
直接放行给主 chatter，``STOP`` 阻断后续 ``probability_bypass`` /
``sub_agent_decision`` 处理器——MC 服务器是单一群聊场景，消息量小且
bot 通常需要即时回应，不应再走概率门或轻量 LLM 判定。

判定逻辑：

- ``chat_stream.platform == "minecraft"`` → ``proceed=True``、
  ``reason="MC 平台自动放行"``，返回 ``EventDecision.STOP``
- 其他平台 → 返回 ``EventDecision.SUCCESS``，``proceed`` 保持默认 ``False``，
  让后续 ``probability_bypass`` 与 ``sub_agent_decision`` 继续判定。

weight 设为 3，高于 ``PrivateChatBypassHandler``（2）、
``ProbabilityBypassHandler``（1）与 ``SubAgentDecisionHandler``（0），
确保 MC 平台判定最先执行。
"""

from __future__ import annotations

from typing import Any

from src.app.plugin_system.api.log_api import get_logger
from src.app.plugin_system.base import BaseEventHandler
from src.app.plugin_system.types import ChatStream
from src.kernel.event import EventDecision

#: NDFC 预处理事件名。直接用字符串字面量订阅，避免对 neo_default_chatter
#: 插件产生导入期硬依赖（运行时 NDFC 已加载，事件总线按字符串匹配）。
_PREPROCESS_EVENT = "neo_default_chatter:preprocess"

#: MC 平台标识（与 mc_adapter.client.adapter.PLATFORM 一致）。
_MC_PLATFORM = "minecraft"

logger = get_logger("mc_chatter.preprocess.bypass")


class MCPreprocessBypassHandler(BaseEventHandler):
    """MC 平台预处理自动放行处理器。

    在 ``neo_default_chatter:preprocess`` 事件链最前端检查 ``platform``，
    MC 平台场景下直接放行给主 chatter，跳过概率门与 sub_agent LLM 判定——
    MC 服务器是单一群聊场景，消息量小且 bot 通常需要即时回应。

    Class Attributes:
        weight: 3，高于 ``PrivateChatBypassHandler``（2）、
            ``ProbabilityBypassHandler``（1）与 ``SubAgentDecisionHandler``
            （0），确保 MC 平台判定最先执行。
        init_subscribe: 订阅 ``neo_default_chatter:preprocess`` 事件。
    """

    name = "mc_preprocess_bypass"
    description = "MC 平台预处理自动放行 - 检测到 minecraft 平台直接放行跳过概率门与 sub_agent 判定"
    weight = 3
    init_subscribe = [_PREPROCESS_EVENT]

    async def execute(
        self, event_name: str, params: dict[str, Any]
    ) -> tuple[EventDecision, dict[str, Any]]:
        """执行 MC 平台放行判定。

        Args:
            event_name: 事件名称（由 EventBus 传入）。
            params: 事件参数字典，包含 ``chat_stream`` 以及预填的决策字段
                ``proceed`` / ``reason`` 等。

        Returns:
            ``(EventDecision, params)``：

            - MC 平台聊天流 → ``(STOP, params)``，``proceed=True``、
              ``reason`` 写入 "MC 平台自动放行"，阻断后续 ``probability_bypass``
              / ``sub_agent`` 处理器；
            - 非 MC 平台 / ``chat_stream`` 缺失 → ``(SUCCESS, params)``，
              ``proceed`` 保持默认 ``False``，让后续处理器继续判定。
        """
        chat_stream = params.get("chat_stream")
        if not isinstance(chat_stream, ChatStream):
            return EventDecision.SUCCESS, params

        if str(chat_stream.platform).lower() != _MC_PLATFORM:
            return EventDecision.SUCCESS, params

        stream_id = chat_stream.stream_id
        params["proceed"] = True
        params["reason"] = "MC 平台自动放行"
        logger.info(f"[MC 平台放行] minecraft 平台直接放行 stream={stream_id[:8]}")
        return EventDecision.STOP, params


__all__ = ["MCPreprocessBypassHandler"]
