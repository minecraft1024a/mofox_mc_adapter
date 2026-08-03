"""MC Chatter 插件：Minecraft 平台专属聊天器。

把 mc_tools 里的「提示词注入器」（原 MinecraftChunkContextHandler）独立成
插件，并基于 NDFC 的 :class:`ConversationSession` 提供专属聊天器：

- :class:`MCChatter`：``associated_platforms=["minecraft"]`` 的聊天器，复用
  NDFC 主会话逻辑，每次会话循环顶部把当前区块快照刷新为 stream 私有 reminder，
  NDFC ``create_request(with_reminder="actor")`` 时自动拾取。
- :class:`MCSendTextAction`：MC 平台的 ``send_text`` action，通过
  ``send_api.send_text`` 走适配器出站路径发送纯文本（MC 没有 reply/at 概念）。
- :class:`MCPreprocessBypassHandler`：订阅 ``neo_default_chatter:preprocess``，
  检测到当前聊天流是 MC 平台时直接放行预处理，跳过概率门与 sub_agent 判定。
"""

__version__ = "1.0.0"
__author__ = "MoFox Team"
