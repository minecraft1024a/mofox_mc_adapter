"""MCSendTextAction：MC 平台的 send_text action。

重新实现 NDFC 的 ``send_text``，针对 MC 平台特性做减法：

- MC 没有 reply / at 概念，只能发送纯文本。
- 直接调用 :func:`send_api.send_text`，走适配器出站路径（``MCAdapter`` 的
  ``_send_chat_envelope`` → bridge WebSocket ``send_chat``），与核心下发的
  普通聊天回复走同一条通道，无需显式 RPC roundtrip。
- ``chatter_allow=["mc_chatter"]``：仅本 chatter 可用，与 NDFC 的
  ``send_text``（``chatter_allow=["neo_default_chatter"]``）互不干扰。
- 不复用 NDFC ``SendTextAction`` 的打字延迟 / @ 用户解析 / 引用回复逻辑
  （MC 平台无意义）。
"""

from __future__ import annotations

import re
from typing import Annotated

from src.app.plugin_system.api.log_api import get_logger
from src.app.plugin_system.api.send_api import send_text as send_api_send_text
from src.app.plugin_system.base import BaseAction

logger = get_logger("mc_chatter.send_text")


class MCSendTextAction(BaseAction):
    """发送文本消息（MC 平台版）。

    通过 :func:`send_api.send_text` 发送纯文本，走适配器出站路径。
    MC 平台无 reply / at 概念，仅支持纯文本聊天。
    """

    name = "send_text"
    description = (
        "发送一段文本消息到 Minecraft 聊天。这是你在 MC 平台唯一发送文本的方式。"
        "每次调用必须提供你想说的话的纯文本内容，不要添加任何标记、格式或理由说明。"
        "MC 聊天不支持引用回复、@ 用户或表情包，仅支持纯文本。"
        "你可以一次调用多次 send_text 分多段发送，但建议合并为一次以减少聊天刷屏。"
    )

    chatter_allow: list[str] = ["mc_chatter"]
    associated_types = ["text"]

    async def execute(
        self,
        content: Annotated[str, "要发送的文本内容，纯文本，不要添加标记或理由"],
    ) -> tuple[bool, str]:
        """执行发送文本消息的逻辑。

        Args:
            content: 要发送的文本内容。会自动剥离 ``reason:`` 后缀（与 NDFC
                ``send_text`` 行为一致，防止 LLM 把行为理由混入正文）。
        """
        if content:
            content = re.split(
                r"[,，]?\s*reason[:：]",
                content,
                flags=re.IGNORECASE,
            )[0].strip()

        if not content:
            return True, "内容为空，跳过发送"

        try:
            success = await send_api_send_text(
                content=content,
                stream_id=self.chat_stream.stream_id,
                platform=self.chat_stream.platform,
            )
        except Exception as error:  # noqa: BLE001
            logger.error(f"send_text 发送失败: {error}")
            return False, f"发送失败: {error}"

        if success:
            return True, f"已发送消息:{content}"
        return False, "发送失败"
