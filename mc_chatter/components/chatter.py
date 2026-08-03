"""MCChatter：Minecraft 平台专属聊天器。

复用 NDFC（neo_default_chatter）的 :class:`ConversationSession` 主会话逻辑，
仅在两处做 MC 专属定制：

1. **每次会话循环顶部刷新区块上下文 reminder**：通过
   :func:`refresh_chunk_reminder` 把 bridge 当前区块快照写入 stream 私有
   ``actor`` bucket，NDFC ``create_request(with_reminder="actor")`` 自动拾取。
   这取代了原 ``MinecraftChunkContextHandler`` 在 ``BEFORE_LLM_REQUEST`` 直接
   插 payload 的做法。
2. **associated_platforms=["minecraft"]**：仅在 MC 平台聊天流中可用，
   QQ / 群等其他平台不会注册本 chatter。

实现方式：

- ``execute()`` 内部构造一个 NDFC :class:`ConversationSession` 并驱动它。
- 用一个**外层包装生成器**包裹 session 的 ``execute()``：每轮 ``asend`` 之前
  先调用 :func:`refresh_chunk_reminder`，再把 resume 透传给 session。
- 这样 reminder 刷新发生在「每次聊天器触发时」（即每轮循环顶部），与用户
  要求一致；session 内部的多轮工具调用不会重复刷新（同一轮内上下文不变）。

恢复事件流转与 :class:`NeoChatter` 完全一致：本 chatter 自身无状态、不解释
``WaitResumeEvent``，仅做「refresh reminder → forward yield → forward asend」
的桥接。所有会话状态、阶段切换都在 :class:`ConversationSession` 内完成。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, AsyncGenerator

from src.app.plugin_system.api.log_api import get_logger
from src.app.plugin_system.base import (
    BaseChatter,
    Failure,
    Stop,
    Success,
    Wait,
    WaitResumeEvent,
)
from src.app.plugin_system.types import ChatType

from ..utils.chunk_reminder import refresh_chunk_reminder

if TYPE_CHECKING:
    from src.app.plugin_system.base import BasePlugin

    from ..config import MCChatterConfig

logger = get_logger("mc_chatter")

#: NDFC 服务签名，用于通过 service_api 拿到 ConversationSession 工厂。
_NDFC_SERVICE_SIGNATURE = "neo_default_chatter:service:chat_core"


class MCChatter(BaseChatter):
    """Minecraft 平台专属聊天器。

    复用 NDFC :class:`ConversationSession` 主会话逻辑，每轮循环顶部把当前
    区块快照刷新为 stream 私有 reminder，由 NDFC ``with_reminder='actor'``
    自动拾取。仅在 MC 平台聊天流中可用。
    """

    name: str = "mc_chatter"
    description: str = (
        "Minecraft 平台专属聊天器：复用 NDFC 会话逻辑，每轮自动注入区块上下文 "
        "system reminder。仅在 minecraft 平台聊天流可用。"
    )
    associated_platforms: list[str] = ["minecraft"]
    chat_type: ChatType = ChatType.ALL
    dependencies: list[str] = []

    async def execute(
        self,
    ) -> AsyncGenerator[Wait | Success | Failure | Stop, WaitResumeEvent | None]:
        """驱动 NDFC 会话，每轮循环顶部刷新区块上下文 reminder。

        本方法是异步生成器，由框架 ``async for`` 驱动：

        1. 通过 ``service_api`` 软查找 NDFC ``chat_core`` 服务，构造
           :class:`ConversationSession`；
        2. 拿到 session 的 ``execute()`` 生成器，进入「refresh → asend → yield」
           循环；
        3. 每次把 session 产出的 ``Wait / Stop / Failure`` 原样转发给框架，
           框架下次 ``asend`` 推入的 ``WaitResumeEvent`` 再透传给 session。

        NDFC 服务未就绪时直接产出 :class:`Failure` 结束会话。
        """
        from src.app.plugin_system.api import service_api

        service = service_api.get_service(_NDFC_SERVICE_SIGNATURE)
        if service is None:
            logger.error(
                "NDFC chat_core 服务未就绪，请确认 neo_default_chatter 插件已加载"
            )
            yield Failure("NDFC chat_core 服务未就绪")
            return

        # NDFC NeoChatterService.create_session 返回 ConversationSession。
        session = service.create_session(
            stream_id=self.stream_id,
        )

        runner = session.execute()
        resume: WaitResumeEvent | None = None
        while True:
            # 每轮循环顶部（即「每次聊天器触发时」）刷新区块上下文 reminder。
            # 失败不阻断会话——refresh_chunk_reminder 内部已吞异常并写日志。
            config = self._get_config()
            await refresh_chunk_reminder(
                stream_id=self.stream_id, config=config
            )

            try:
                result = await runner.asend(resume)
            except StopAsyncIteration:
                return
            resume = yield result

    def _get_config(self) -> "MCChatterConfig | None":
        """获取本插件配置实例；类型不匹配或未加载时返回 None。"""
        from ..config import MCChatterConfig

        config = self.plugin.config
        if isinstance(config, MCChatterConfig):
            return config
        return None
