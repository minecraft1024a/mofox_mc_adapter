"""破坏方块工具。

提供给 LLM 的 Tool，用于让 bot 破坏指定坐标的方块。
底层通过 bridge 的 ``break_block`` RPC（由
``server/src/tools/break_block.ts`` 实现），调用 mineflayer 的 ``dig`` API。

工具语义：
- ``action='dig'``：破坏 ``position`` 指定坐标的方块（x/y/z）。
  bot 会先朝方块方向看（除非 force_look='ignore'），然后挖掘。
  挖掘耗时取决于方块硬度与手持工具。
- ``action='can_dig'``：仅查询能否破坏（不实际挖掘）。
- ``action='stop'``：停止当前挖掘。

工作流约定：
1. 用 get_surroundings 或 get_status 确认 bot 位置。
2. 必要时用 view_inventory 确认手持合适的工具。
3. 调用 dig 破坏方块；破坏多个方块时分别调用或循环。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any

from src.app.plugin_system.api import service_api
from src.app.plugin_system.base import BaseTool
from src.kernel.logger import get_logger

if TYPE_CHECKING:
    from mc_adapter.bridge_service import MCBridgeService

logger = get_logger("mc_tools")

_BRIDGE_SERVICE_SIGNATURE = "mc_adapter:service:mc_bridge"


class BreakBlockTool(BaseTool):
    """让 MC bot 破坏指定坐标的方块。

    通过 ``MCBridgeService.call_rpc('break_block', args)`` 调用 bridge 的
    ``break_block`` RPC，底层由 mineflayer 的 ``dig`` 实现。
    """

    name: str = "break_block"
    description: str = (
        "让 MC bot 破坏指定坐标的方块。\n\n"
        "【操作类型 action】\n"
        "- 'dig'：破坏 position 指定的方块（必需 x/y/z）。\n"
        "- 'can_dig'：仅查询能否破坏（不实际挖掘）。\n"
        "- 'stop'：停止当前挖掘。\n\n"
        "【使用时机】\n"
        "- 用户说「挖掉这块方块」「破坏这个方块」「采集 xxx」时调用 dig。\n"
        "- 不确定能否破坏某方块时先调用 can_dig。\n"
        "- 用户说「停下」「别挖了」时调用 stop。\n\n"
        "【决策规则】\n"
        "1. 坐标必须由用户提供，不要凭空猜测；若用户只说方向，可先用\n"
        "   get_surroundings 列出附近方块再让用户确认。\n"
        "2. 不同方块的挖掘耗时差异巨大（石头慢、泥土快）；工具合适时会加速。\n"
        "3. dig 失败时（如方块不可达、不在加载范围），如实告知用户。\n\n"
        "【参数】\n"
        "- x, y, z：方块坐标；action='dig'/'can_dig' 时必需。\n"
        "- force_look：dig 时可选，是否强制朝向方块：\n"
        "  true（默认，会先看方块）/ false（必须可见方块）/ 'ignore'（不转向）。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str,
            "操作类型：'dig'（破坏）/ 'can_dig'（查询能否破坏）/ 'stop'（停止）",
        ],
        x: Annotated[float, "方块 x 坐标；dig/can_dig 时必需"] = 0.0,
        y: Annotated[float, "方块 y 坐标；dig/can_dig 时必需"] = 0.0,
        z: Annotated[float, "方块 z 坐标；dig/can_dig 时必需"] = 0.0,
        force_look: Annotated[
            str,
            "dig 时是否强制朝向方块：'true'/'false'/'ignore'，默认 'true'",
        ] = "true",
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行破坏方块操作。

        Args:
            action: 操作类型（dig/can_dig/stop）。
            x/y/z: 方块坐标（仅 dig/can_dig 需要）。
            force_look: 朝向策略（仅 dig 生效）。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("dig", "can_dig", "stop"):
            return False, f"无效的 action: {action!r}，应为 'dig' / 'can_dig' / 'stop'"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"action": action_norm}
        if action_norm in ("dig", "can_dig"):
            for name, val in (("x", x), ("y", y), ("z", z)):
                try:
                    args[name] = int(val)
                except (TypeError, ValueError):
                    return False, f"无效的 {name} 坐标: {val!r}"
            if action_norm == "dig":
                fl = (force_look or "true").strip().lower()
                if fl == "true":
                    args["force_look"] = True
                elif fl == "false":
                    args["force_look"] = False
                elif fl == "ignore":
                    args["force_look"] = "ignore"
                else:
                    return (
                        False,
                        f"无效的 force_look: {force_look!r}，应为 'true'/'false'/'ignore'",
                    )

        result = await bridge_service.call_rpc("break_block", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"破坏方块失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
