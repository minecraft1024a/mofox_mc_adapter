"""聊天、私聊、补全、等待消息和资源包响应工具。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc

_VALID_ACTIONS = ("chat", "whisper", "tab_complete", "await_message", "resource_pack")


class CommunicationActionTool(BaseTool):
    """执行标准 Minecraft 通信和资源包响应操作。"""

    name: str = "communication_action"
    description: str = (
        "Minecraft 通信：chat 发送聊天；whisper 私聊指定 username；tab_complete 查询"
        "命令/文本补全；await_message 等待任一 patterns 出现；resource_pack 接受或拒绝"
        "服务器资源包。仅执行允许普通玩家执行的通信，管理员命令仍用 run_command 且"
        "需要服务器权限。"
    )
    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[str, "chat/whisper/tab_complete/await_message/resource_pack"] = "chat",
        message: Annotated[str, "聊天、私聊或单个等待模式"] = "",
        username: Annotated[str, "私聊目标玩家"] = "",
        text: Annotated[str, "tab_complete 输入"] = "",
        patterns: Annotated[list[str] | None, "await_message 等待的文本模式"] = None,
        timeout_ms: Annotated[int, "补全或等待超时毫秒"] = 30000,
        assume_command: Annotated[bool, "补全时是否按命令解释"] = False,
        send_block_in_sight: Annotated[bool, "补全时是否发送准星方块"] = False,
        accept: Annotated[bool, "是否接受资源包"] = True,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行通信操作。"""
        action_norm = action.strip().lower()
        if action_norm not in _VALID_ACTIONS:
            return False, f"无效 action，应为 {'/'.join(_VALID_ACTIONS)}"
        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "chat":
            if not message.strip():
                return False, "chat 需要 message"
            args["message"] = message
        elif action_norm == "whisper":
            if not username.strip() or not message.strip():
                return False, "whisper 需要 username 和 message"
            args.update(username=username, message=message)
        elif action_norm == "tab_complete":
            if not text.strip():
                return False, "tab_complete 需要 text"
            args.update(
                text=text,
                timeout_ms=timeout_ms,
                assume_command=assume_command,
                send_block_in_sight=send_block_in_sight,
            )
        elif action_norm == "await_message":
            if not patterns and not message.strip():
                return False, "await_message 需要 patterns 或 message"
            args.update(patterns=patterns or [message], timeout_ms=timeout_ms)
        else:
            args["accept"] = accept
        return await call_bridge_rpc("communication_action", args, "通信操作失败")