"""MC 会话管理工具（跨平台）。

提供给 LLM 的 Tool，用于让 bot 加入/离开 Minecraft 服务器。
**关键差异**：本工具 ``associated_platforms=[]``（所有平台可用）--
因为"进游戏"这个动作通常从 QQ/其他聊天流触发（用户说「跟我一起
玩 MC」），而不是在 MC 平台流里触发。

底层通过 ``mc_adapter`` 插件的 ``MCBridgeManager``：
- 启动 mc-bridge（Node.js）进程（未运行时自动拉起）
- 等待 bot 进服（get_status.online=true）
- 停止 bridge / 让 bot 退出

工具语义：
- ``action='join'``：加入游戏。启动 bridge（如未运行）-> 等待 bot 进服。
- ``action='leave'``：退出游戏。让 bot 退出并停止 bridge 进程。
- ``action='status'``：查询连接状态（进程/桥接/bot 在线/位置/血量）。

"听话"约束：
- join 前会检查 bridge 是否已在运行，避免重复启动。
- 启动/进服等待有超时（默认 30 秒），超时如实报告，不假装成功。
- 需要 mc-bridge 已构建（dist/index.js 存在）；未构建时给出明确指引。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated

from src.app.plugin_system.api import service_api
from src.app.plugin_system.base import BaseTool
from src.kernel.logger import get_logger

if TYPE_CHECKING:
    from mc_adapter.bridge_manager import MCBridgeManager
    from mc_adapter.bridge_service import MCBridgeService

logger = get_logger("mc_tools")

_BRIDGE_SERVICE_SIGNATURE = "mc_adapter:service:mc_bridge"


def _get_bridge_manager() -> "MCBridgeManager | None":
    """软获取 MCBridgeManager；未初始化时返回 None。

    Returns:
        全局 bridge 管理器实例，或 None（mc_adapter 插件未加载时）。
    """
    try:
        from mc_adapter.bridge_manager import get_bridge_manager

        return get_bridge_manager()
    except Exception:  # noqa: BLE001
        return None


class MCSessionTool(BaseTool):
    """管理 bot 的 Minecraft 会话（加入/退出/状态）。

    本工具为**跨平台**工具（``associated_platforms=[]``），用户在任何
    聊天流（包括 QQ/群聊）里说"一起玩 MC"都能触发 join 进服动作。
    """

    name: str = "mc_session"
    description: str = (
        "管理 MC bot 的游戏会话：加入服务器、退出服务器、查询连接状态。\n"
        "**跨平台可用**--在任何聊天流（包括 QQ）里都能调用，用于启动/停止"
        " Minecraft 游戏连接。\n\n"
        "【操作类型 action】\n"
        "- 'join'：加入游戏。自动启动 mc-bridge 进程（如未运行）并等待 bot 进服。\n"
        "- 'leave'：退出游戏。让 bot 退出并停止 bridge 进程。\n"
        "- 'status'：查询连接状态（进程是否在跑/bot 是否在线/位置/血量）。\n\n"
        "【使用时机】\n"
        "- 用户说「跟我一起玩 MC」「进游戏」「上游戏」「开黑」等时调用 join。\n"
        "- 用户说「不玩了」「下游戏」「关服」时调用 leave。\n"
        "- 想确认 bot 是否在线/在哪时调用 status。\n\n"
        "【决策规则】\n"
        "1. 这是**跨平台**工具：用户在任何地方说一起玩 MC，都先调 join 进服，"
        "进服成功后再在游戏里互动。\n"
        "2. join 会自动启动 bridge 进程（首次约需 5-30 秒，含 npm 启动 + bot 进服）。\n"
        "3. join 成功会返回进服确认；失败会返回原因（bridge 未构建/服务器连不上/"
        "认证失败等），如实告知。\n"
        "4. leave 会先让 bot 退出游戏，再停止 bridge 进程。\n"
        "5. 重复 join 不会重复启动（已在运行则直接确认）；重复 leave 也安全。\n\n"
        "【参数】\n"
        "- action：'join' / 'leave' / 'status'，默认 'status'。"
    )

    # 关键：所有平台可用（进游戏从 QQ 等聊天流触发）
    associated_platforms: list[str] = []

    async def _say_hello(self) -> None:
        """进服后主动在游戏里打招呼，激活互动（失败不阻断）。"""
        try:
            service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
            if service is None:
                return
            bridge_service: "MCBridgeService" = service  # type: ignore[assignment]
            await bridge_service.send_chat("来陪我玩MC吧！")
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"进服打招呼失败: {exc}")

    async def execute(
        self,
        action: Annotated[
            str,
            "操作类型：'join'（加入游戏）/ 'leave'（退出游戏）/ 'status'（查询状态）",
        ] = "status",
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行 MC 会话操作。

        Args:
            action: join / leave / status。

        Returns:
            (是否成功, 结果)。成功时 result 为状态摘要字符串或详细字典；
            失败时为错误说明字符串。
        """
        action_norm = (action or "status").strip().lower()
        if action_norm not in ("join", "leave", "status"):
            return (
                False,
                f"无效的 action: {action!r}，应为 'join' / 'leave' / 'status'",
            )

        manager = _get_bridge_manager()
        if manager is None:
            return False, "MC bridge 管理器未就绪（mc_adapter 插件未加载）"

        if action_norm == "join":
            ok, msg = await manager.start_bridge()
            if not ok:
                return False, msg
            # 等 bot 进服
            online, online_msg = await manager.wait_bot_online()
            if online:
                # 进服后主动在游戏里打招呼，激活互动（灵动开场）。
                await self._say_hello()
                return True, f"{msg}；{online_msg}。现在可以一起玩啦！"
            return True, f"{msg}；但{online_msg}"

        if action_norm == "leave":
            ok, msg = await manager.stop_bridge()
            if ok:
                return True, f"{msg}。已退出游戏。"
            return False, msg

        # status
        status = await manager.get_bridge_status()
        if status.get("bot_online"):
            pos = status.get("position") or {}
            parts = [
                "MC bot 在线",
                (
                    f"位置: ({pos.get('x', '?')}, "
                    f"{pos.get('y', '?')}, "
                    f"{pos.get('z', '?')})"
                    if pos
                    else ""
                ),
                f"血量: {status.get('health')}" if status.get("health") is not None else "",
                f"服务器: {status.get('server')}" if status.get("server") else "",
            ]
            return True, {
                "bot_online": True,
                **status,
                "summary": "；".join(p for p in parts if p),
            }
        if status.get("bridge_responding"):
            return True, {
                "bot_online": False,
                **status,
                "summary": "bridge 已连接但 bot 未进服",
            }
        return True, {
            "bot_online": False,
            **status,
            "summary": "MC 未连接（bridge 未运行）",
        }
