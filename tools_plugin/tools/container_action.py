"""容器操作工具。

提供给 LLM 的 Tool，用于操作容器窗口：打开箱子/熔炉/工作台/村民交易等，
查看内容、移动/放入/取出物品。
底层通过 bridge 的 ``container_action`` RPC（由
``server/src/tools/container_action.ts`` 实现），调用 mineflayer 的
``openContainer`` / ``openFurnace`` / ``openDispenser`` / ``openEnchantmentTable`` /
``openAnvil`` / ``openVillager`` / ``moveSlotItem`` / ``closeWindow`` API。

工具语义：
- ``action='open'``：打开容器方块（需 x/y/z）或村民交易窗口（需 id）。
- ``action='list'``：查看当前窗口槽位内容。
- ``action='move'``：在窗口内移动物品（from_slot -> to_slot）。
- ``action='put'``：把背包物品放入容器。
- ``action='take'``：从容器取物品到背包。
- ``action='close'``：关闭当前窗口。

槽位编号（mineflayer 窗口槽位）：
- 容器窗口：0-26 = 容器本身；27-35 = 玩家主背包；36-44 = 快捷栏。
- 玩家背包：9-35 = 主背包；36-44 = 快捷栏。

工作流约定：
1. 用 activate_block 或直接 open 打开容器。
2. 用 list 查看内容。
3. 用 put/take/move 整理物品。
4. 完成后 close 关闭窗口（窗口打开时 bot 不能移动/战斗）。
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

_VALID_ACTIONS = ("open", "close", "list", "move", "put", "take")


class ContainerActionTool(BaseTool):
    """让 MC bot 操作容器（箱子/熔炉/工作台/村民交易等）。"""

    name: str = "container_action"
    description: str = (
        "让 MC bot 操作容器窗口（箱子/熔炉/工作台/附魔台/铁砧/村民交易等）。\n\n"
        "【操作类型 action】\n"
        "- 'open'：打开容器。传 x/y/z 打开容器方块；或传 id 打开村民交易窗口。\n"
        "- 'list'：查看当前窗口槽位内容（含槽位号、物品名、数量）。\n"
        "- 'move'：在窗口内移动物品，需 from_slot 和 to_slot。\n"
        "- 'put'：把背包物品放入容器（背包槽位 -> 容器槽位）。\n"
        "- 'take'：从容器取物品到背包（容器槽位 -> 快捷栏）。\n"
        "- 'close'：关闭当前窗口。\n\n"
        "【参数】\n"
        "- x, y, z：容器方块坐标（open 用）。\n"
        "- id：村民实体 id（open 用，打开交易窗口）。\n"
        "- from_slot / to_slot：move 用的源/目标槽位。\n"
        "- item：put/take 用，按物品名匹配（如 'iron_ingot'）。\n"
        "- count：put/take 的精确数量；省略表示源槽整组。\n\n"
        "【槽位约定】\n"
        "- 容器窗口：0-26 = 容器；27-35 = 主背包；36-44 = 快捷栏。\n"
        "- 玩家背包：9-35 = 主背包；36-44 = 快捷栏。\n\n"
        "【使用时机】\n"
        "- 用户说「打开箱子看看」「把铁锭放进箱子」「把箱子里的钻石拿出来」等。\n\n"
        "【决策规则】\n"
        "1. 窗口打开后 bot 不能移动/战斗，操作完务必 close。\n"
        "2. 容器需在约 4 格内，过远先 goto_position 靠近。\n"
        "3. 村民交易：interact_entity 右键村民或用本工具 open 传 id。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[
            str, "操作类型：'open'/'close'/'list'/'move'/'put'/'take'"
        ] = "list",
        x: Annotated[float, "容器方块 x 坐标（open 用）"] = 0.0,
        y: Annotated[float, "容器方块 y 坐标（open 用）"] = 0.0,
        z: Annotated[float, "容器方块 z 坐标（open 用）"] = 0.0,
        id: Annotated[float, "村民实体 id（open 用，打开交易窗口）"] = 0.0,
        from_slot: Annotated[float, "源槽位（move/put/take 用）"] = -1.0,
        to_slot: Annotated[float, "目标槽位（move 用）"] = -1.0,
        item: Annotated[str, "物品名（put/take 用），如 'iron_ingot'"] = "",
        count: Annotated[int | None, "put/take 精确数量；省略表示整组"] = None,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行容器操作。

        Args:
            action: 操作类型。
            x/y/z: 容器坐标。
            id: 村民实体 id。
            from_slot/to_slot: 槽位。
            item: 物品名。
            count: put/take 数量。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in _VALID_ACTIONS:
            return False, f"无效的 action: {action!r}，应为 {'/'.join(_VALID_ACTIONS)}"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "open":
            if id:
                args["id"] = int(id)
            else:
                for name, val in (("x", x), ("y", y), ("z", z)):
                    try:
                        args[name] = int(val)
                    except (TypeError, ValueError):
                        return False, f"无效的 {name} 坐标: {val!r}"
        if from_slot >= 0:
            args["from_slot"] = int(from_slot)
        if to_slot >= 0:
            args["to_slot"] = int(to_slot)
        if (item or "").strip():
            args["item"] = str(item).strip()
        if count is not None:
            if count < 1:
                return False, "count 必须大于 0"
            args["count"] = count

        if action_norm in ("move", "put", "take") and "item" not in args and "from_slot" not in args:
            return False, f"{action_norm} 需要 from_slot 或 item 参数"

        result = await bridge_service.call_rpc("container_action", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"容器操作失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
