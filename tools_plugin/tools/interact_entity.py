"""交互实体工具。

提供给 LLM 的 Tool，用于让 bot 右键交互指定实体：激活（点村民/动物）、
对实体使用手持物品（喂食/剪毛等）、骑乘/下马。
底层通过 bridge 的 ``interact_entity`` RPC（由
``server/src/tools/interact_entity.ts`` 实现），调用 mineflayer 的
``activateEntity`` / ``useOn`` / ``mount`` / ``dismount`` API。

工具语义：
- ``action='activate'``：右键点实体（打开村民交易面板等，具体行为由服务器决定）。
- ``action='use_on'``：对手持物品作用目标实体（如用剪刀剪羊毛、用桶挤奶）。
- ``action='mount'``：骑乘可骑乘实体（马/猪/船等）。
- ``action='dismount'``：从当前骑乘物下来（无需 target）。

工作流约定：
1. 用 get_surroundings 找到目标实体及 id。
2. 需要手持特定物品时先 equip_item。
3. 交互距离约 4 格，过远先 goto_position 靠近。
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


class InteractEntityTool(BaseTool):
    """让 MC bot 右键交互指定实体。"""

    name: str = "interact_entity"
    description: str = (
        "让 MC bot 右键交互指定实体。\n\n"
        "【操作类型 action】\n"
        "- 'activate'（默认）：右键点实体（如点村民打开交易面板、点动物互动）。\n"
        "- 'use_on'：对实体使用手持物品（如用剪刀剪羊毛、用桶挤奶）。\n"
        "- 'mount'：骑乘实体（马/猪/船等）。\n"
        "- 'dismount'：从当前骑乘物下来（不需要 target）。\n\n"
        "【参数】\n"
        "- id：实体 id（推荐，来自 get_surroundings 的 entities[].id）。\n"
        "- target：实体名称/类型（如 'villager'、'sheep'、'horse'），id 缺失时使用。\n\n"
        "【使用时机】\n"
        "- 用户说「和村民交易」「点一下那只羊」「骑上马」「下来」等时调用。\n"
        "- 打开村民交易后，用 container_action 查看/完成交易。\n\n"
        "【决策规则】\n"
        "1. 优先用 get_surroundings 获取实体 id 再交互。\n"
        "2. 交互距离约 4 格，过远先 goto_position 靠近。\n"
        "3. use_on 需要先 equip_item 手持对应物品（如剪刀）。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str,
            "操作类型：'activate'（右键点实体）/ 'use_on'（用物品作用实体）/ 'mount'（骑乘）/ 'dismount'（下马）",
        ] = "activate",
        id: Annotated[float, "实体 id（来自 get_surroundings），与 target 二选一"] = 0.0,
        target: Annotated[str, "实体名称/类型，id 缺失时使用"] = "",
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行实体交互操作。

        Args:
            action: 操作类型。
            id: 实体 id（优先）。
            target: 实体名称/类型。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("activate", "use_on", "mount", "dismount"):
            return False, f"无效的 action: {action!r}，应为 'activate'/'use_on'/'mount'/'dismount'"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"action": action_norm}
        try:
            if id:
                args["id"] = int(id)
        except (TypeError, ValueError):
            return False, f"无效的 id: {id!r}"
        if (target or "").strip():
            args["target"] = str(target).strip()

        if action_norm != "dismount" and not args.get("id") and not args.get("target"):
            return False, "需要 id 或 target 参数指定交互目标"

        result = await bridge_service.call_rpc("interact_entity", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"实体交互失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
