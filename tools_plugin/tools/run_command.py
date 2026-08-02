"""执行命令工具。

提供给 LLM 的 Tool，用于让 bot 执行 Minecraft 服务器命令（聊天栏输入）。
底层通过 bridge 的 ``run_command`` RPC（由
``server/src/tools/run_command.ts`` 实现），调用 mineflayer 的 ``chat`` API。

工具语义：
- 在聊天栏输入命令：/tp、/give、/gamemode、/time set day 等。
- 命令是否生效取决于服务器权限（op / 命令权限等级）。

注意：
- 非 op 玩家执行管理命令会被服务器拒绝（会收到系统消息）。
- 命令输出（服务器返回文本）不在返回值中，通过聊天/系统消息回传。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated

from src.app.plugin_system.api import service_api
from src.app.plugin_system.base import BaseTool
from src.kernel.logger import get_logger

if TYPE_CHECKING:
    from mc_adapter.bridge_service import MCBridgeService

logger = get_logger("mc_tools")

_BRIDGE_SERVICE_SIGNATURE = "mc_adapter:service:mc_bridge"


class RunCommandTool(BaseTool):
    """让 MC bot 执行服务器命令。"""

    name: str = "run_command"
    description: str = (
        "让 MC bot 执行 Minecraft 服务器命令（聊天栏输入）。\n\n"
        "【参数】\n"
        "- command：命令文本（可带或不带 '/' 前缀），如 'tp @p 100 64 100'、"
        "'give @s diamond 1'、'time set day'。\n\n"
        "【使用时机】\n"
        "- 用户说「传送到 xxx」「给我个钻石」「切换创造模式」「设置白天」等。\n\n"
        "【决策规则】\n"
        "1. 命令是否生效取决于服务器权限：/tp、/give、/gamemode 等管理命令"
        "需要 op 权限，非 op 会被服务器拒绝。\n"
        "2. 命令输出不包含在返回值中；执行结果通过聊天/系统消息回传，"
        "可留意后续消息。\n"
        "3. 普通聊天请用 send_chat 工具，本工具专用于命令。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        command: Annotated[str, "命令文本，如 'tp @p 100 64 100'"],
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行服务器命令。

        Args:
            command: 命令文本。

        Returns:
            (是否成功, 结果)。
        """
        cmd = (command or "").strip()
        if not cmd:
            return False, "command 参数不能为空"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        result = await bridge_service.call_rpc("run_command", {"command": cmd})
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"执行命令失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
