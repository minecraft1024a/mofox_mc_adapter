"""Minecraft 工作站高层操作工具。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc

_VALID_ACTIONS = (
    "open",
    "status",
    "close",
    "furnace_put_input",
    "furnace_put_fuel",
    "furnace_take_input",
    "furnace_take_fuel",
    "furnace_take_output",
    "enchant_put_item",
    "enchant_put_lapis",
    "enchant_options",
    "enchant",
    "enchant_take",
    "anvil_rename",
    "anvil_combine",
    "trades",
    "trade",
)


class WorkstationActionTool(BaseTool):
    """操作通用窗口以及熔炉、附魔台、铁砧和村民交易。"""

    name: str = "workstation_action"
    description: str = (
        "打开和操作 Minecraft 工作站。open 用 x/y/z 打开方块工作站，或 entity_id "
        "打开村民/实体窗口；status/close 查看或关闭。熔炉支持 put_input/put_fuel/"
        "take_output；附魔支持放物品、放青金石、查询选项、选择附魔和取回；铁砧支持"
        "重命名/合并；村民支持 trades/trade。切石机、织布机、锻造台、制图台、砂轮、"
        "酿造台、信标等通用 GUI 用 open/status 查看槽位，再用 item_transfer move/click "
        "操作，最后 close。"
    )
    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[str, "工作站 action"] = "status",
        x: Annotated[int | None, "open 的方块 x"] = None,
        y: Annotated[int | None, "open 的方块 y"] = None,
        z: Annotated[int | None, "open 的方块 z"] = None,
        entity_id: Annotated[int | None, "open 的村民/实体 id"] = None,
        item_slot: Annotated[int | None, "玩家背包中的主要物品槽位"] = None,
        item: Annotated[str, "主要物品名"] = "",
        second_slot: Annotated[int | None, "anvil_combine 第二物品槽位"] = None,
        second_item: Annotated[str, "anvil_combine 第二物品名"] = "",
        count: Annotated[int, "放入或交易次数"] = 1,
        choice: Annotated[int, "附魔选项 0-2"] = 0,
        index: Annotated[int, "村民报价索引"] = 0,
        name: Annotated[str, "铁砧新名称"] = "",
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行工作站操作。"""
        action_norm = action.strip().lower()
        if action_norm not in _VALID_ACTIONS:
            return False, f"无效 action，应为 {'/'.join(_VALID_ACTIONS)}"
        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "open":
            if entity_id is not None:
                args["entity_id"] = entity_id
            elif x is not None and y is not None and z is not None:
                args.update(x=x, y=y, z=z)
            else:
                return False, "open 需要 x/y/z 或 entity_id"
        if item_slot is not None:
            args["item_slot"] = item_slot
        if item.strip():
            args["item"] = item.strip()
        if second_slot is not None:
            args["second_slot"] = second_slot
        if second_item.strip():
            args["second_item"] = second_item.strip()
        if action_norm.startswith("furnace_put") or action_norm == "trade":
            args["count"] = count
        if action_norm == "enchant":
            args["choice"] = choice
        if action_norm == "trade":
            args["index"] = index
        if action_norm.startswith("anvil_"):
            args["name"] = name
        return await call_bridge_rpc("workstation_action", args, "工作站操作失败")