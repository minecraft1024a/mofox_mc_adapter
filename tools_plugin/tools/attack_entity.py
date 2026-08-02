"""攻击实体工具。

提供给 LLM 的 Tool，用于让 bot 左键攻击指定实体（玩家/怪物/动物）。
底层通过 bridge 的 ``attack_entity`` RPC（由
``server/src/tools/attack_entity.ts`` 实现），调用 mineflayer 的 ``attack`` API。

工具语义：
- 按 ``id``（get_surroundings 返回的实体 id）或 ``target``（名称/类型）
  定位目标，然后左键攻击一次。
- 攻击需要目标在约 3 格交互距离内；过远时先 goto_position 靠近。

工作流约定：
1. 用 get_surroundings 找到目标实体及 id。
2. 若距离过远，先 goto_position 靠近。
3. 调用本工具攻击；对需要连续攻击的场景可多次调用。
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


class AttackEntityTool(BaseTool):
    """让 MC bot 左键攻击指定实体。"""

    name: str = "attack_entity"
    description: str = (
        "让 MC bot 左键攻击指定实体（玩家/怪物/动物）。\n\n"
        "【参数】\n"
        "- id：实体 id（推荐，来自 get_surroundings 的 entities[].id）。\n"
        "- target：实体名称/类型（如 'zombie'、'cow'、玩家名），id 缺失时使用。\n\n"
        "【使用时机】\n"
        "- 用户说「打它」「攻击那只僵尸」「打怪」等时调用。\n"
        "- 目标在约 3 格内才能攻击；过远先 goto_position 靠近再打。\n\n"
        "【决策规则】\n"
        "1. 优先用 get_surroundings 获取实体 id 再攻击，避免误伤。\n"
        "2. 攻击玩家前请确认用户意图（PVP 不可逆，谨慎）。\n"
        "3. 攻击成功后 bot 手持工具耐久会消耗；怪物可能反击。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        id: Annotated[float, "实体 id（来自 get_surroundings），与 target 二选一"] = 0.0,
        target: Annotated[str, "实体名称/类型（如 'zombie'、'cow'），id 缺失时使用"] = "",
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行攻击操作。

        Args:
            id: 实体 id（优先）。
            target: 实体名称/类型。

        Returns:
            (是否成功, 结果)。
        """
        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {}
        try:
            if id:
                args["id"] = int(id)
        except (TypeError, ValueError):
            return False, f"无效的 id: {id!r}"
        if (target or "").strip():
            args["target"] = str(target).strip()

        if not args:
            return False, "需要 id 或 target 参数指定攻击目标"

        result = await bridge_service.call_rpc("attack_entity", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"攻击失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
