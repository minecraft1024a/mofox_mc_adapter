"""MC Adapter 工具集合。

每个 ``.py`` 文件定义一个 ``BaseTool`` 子类，对应一个 bridge RPC method。
工具类在 ``plugin.py`` 中按 ``tools`` 配置开关条件注册到 LLM tool 调度器。

设计：
- 工具层只做"编排"——把 LLM 的自然语言意图转译为 bridge RPC 调用，
  再把 bridge 返回的结构化结果格式化回 LLM 可读的文本/字典。
- 工具的状态全部由 bridge 端持有（如跟随目标、活跃标志），Python 端
  不缓存任何运行时状态，避免与 bridge 失同步。
- bridge 端的 RPC 总是注册，工具开关仅控制是否以 BaseTool 形式
  暴露给 LLM——关闭工具后，仍可通过 ``MCBridgeService`` 直接代码调用。
"""

from __future__ import annotations

from .follow_player import FollowPlayerTool

__all__ = ["FollowPlayerTool"]
