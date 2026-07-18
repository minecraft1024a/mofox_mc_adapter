"""跟随玩家工具。

提供给 LLM 的 Tool，用于让 MC bot 跟随指定玩家。底层通过 bridge
的 ``follow_player`` RPC（由 ``server/src/tools/follow_player.ts`` 实现）
驱动 mineflayer-pathfinder 的 ``GoalFollow`` 动态目标。

工具语义：
- ``action='start'``：开始跟随 ``username`` 指定的玩家，``range`` 控制跟随
  距离（方块）。bot 会持续寻路靠近目标，直到目标离开可见范围、下线，
  或被显式停止。
- ``action='stop'``：停止当前跟随。
- ``action='status'``：查询当前跟随状态（不修改状态）。

工作流约定（写入工具描述，供 LLM 遵循）：
1. 调用 status 确认当前是否在跟随。
2. 收到 "跟我来" / "跟随我" 等意图后，调用 start 开始跟随调用者用户名。
3. 用户离开或要求停止时调用 stop。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any

from src.app.plugin_system.api import service_api
from src.app.plugin_system.base import BaseTool
from src.kernel.logger import get_logger

if TYPE_CHECKING:
    from ..bridge_service import MCBridgeService

logger = get_logger("mc_adapter")

#: MCBridgeService 的组件签名，用于通过 service_api 获取 Service 实例
_BRIDGE_SERVICE_SIGNATURE = "mc_adapter:service:mc_bridge"


class FollowPlayerTool(BaseTool):
    """让 MC bot 跟随指定玩家。

    通过 ``MCBridgeService.follow_player`` 调用 bridge 的 ``follow_player``
    RPC，底层由 mineflayer-pathfinder 的 ``GoalFollow`` 动态目标驱动。
    跟随是长任务：调用 start 后 bot 持续寻路，直到 stop / 目标丢失 /
    bot 断开。
    """

    tool_name: str = "follow_player"
    tool_description: str = (
        "控制 MC bot 跟随指定玩家。\n\n"
        "【操作类型 action】\n"
        "- 'start'：开始跟随 username 指定的玩家，bot 会持续寻路靠近目标。\n"
        "- 'stop'：停止当前跟随。\n"
        "- 'status'：查询当前跟随状态（不修改状态）。\n\n"
        "【使用时机】\n"
        "- 用户说「跟我来」「跟着我」「跟随我」等意图时，用 start 并将"
        "用户名作为 username 传入。\n"
        "- 用户说「停下」「别跟了」「在这里等着」时，用 stop。\n"
        "- 不确定当前是否在跟随时，可先调用 status 确认。\n\n"
        "【决策规则】\n"
        "1. start 前若不确定用户名，可先调用 status；不要凭空猜测。\n"
        "2. start 失败时（如玩家不在线），如实告知用户并询问下一步。\n"
        "3. 收到 stop 之外的「暂停」语义时也用 stop——bridge 没有暂停概念。\n\n"
        "【参数】\n"
        "- username：action='start' 时必需，目标玩家用户名。\n"
        "- range：action='start' 时可选，跟随距离（方块），默认 1，范围 [1, 8]。"
        "值越小跟得越紧；过大时玩家跑远 bot 才会追，效果不明显。"
    )

    #: 仅在 MC 平台聊天流中可用——避免在其他平台（QQ/群）误触发
    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str,
            "操作类型：'start'（开始跟随）/ 'stop'（停止跟随）/ 'status'（查询状态）",
        ],
        username: Annotated[
            str,
            "目标玩家用户名；action='start' 时必需，其他 action 忽略此参数",
        ] = "",
        range: Annotated[
            int,
            "跟随距离（方块），action='start' 时可选，默认 1，范围 [1, 8]",
        ] = 1,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行跟随玩家操作。

        Args:
            action: 操作类型（start/stop/status）。
            username: 目标玩家用户名（仅 start 需要）。
            range: 跟随距离（仅 start 生效，默认 1，范围 [1, 8]）。

        Returns:
            (是否成功, 结果文本或结构化字典)。成功时 result 形如::

                # start
                {"following": true, "target": "<username>", "range": <n>}
                # stop
                {"following": false, "target": "<username|null>", "reason": "<str>"}
                # status
                {"following": <bool>, "target": "<username|null>",
                 "range": <n>, "last_reason": "<str>", "updated_at": <ms>}
        """
        action_normalized = (action or "").strip().lower()
        if action_normalized not in ("start", "stop", "status"):
            return False, f"无效的 action: {action!r}，应为 'start' / 'stop' / 'status'"

        # 获取 MCBridgeService 实例（按签名查找，不直接耦合源码）
        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        # 构造 bridge rpc 的 args
        rpc_args: dict[str, Any] = {"action": action_normalized}
        if action_normalized == "start":
            username_clean = (username or "").strip()
            if not username_clean:
                return False, "action='start' 时 username 不能为空"
            rpc_args["username"] = username_clean
            rpc_args["range"] = int(range) if isinstance(range, (int, float)) else 1

        # 调用 bridge RPC（通过 adapter_command 通道）
        result = await bridge_service.follow_player(rpc_args)

        # result 形如 {"status": "ok", "data": {...}, "message": ""}
        # 或 {"status": "error", "message": "..."} / {"status": "failed", ...}
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            err_msg = message or f"bridge rpc 失败: {result}"
            logger.warning(f"follow_player 调用失败: action={action_normalized} result={result}")
            return False, err_msg

        # 成功：把 data 原样回传（LLM 友好的结构化字典）
        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
