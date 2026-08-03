"""精确物品转移、窗口点击和写书工具。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc

_VALID_ACTIONS = ("move", "click", "write_book")


class ItemTransferTool(BaseTool):
    """在当前窗口中精确转移物品或执行底层槽位操作。"""

    name: str = "item_transfer"
    description: str = (
        "精确操作当前打开的 Minecraft 窗口。move 把指定数量从 from_slot 搬到 "
        "to_slot；click 用 slot/mouse_button/mode 执行窗口点击；write_book 把 pages "
        "写入 item_slot 的 writable_book。先用 container_action 或 workstation_action "
        "open/list 获取真实槽位号，操作完关闭窗口。普通数量存取优先用 move，只有工作站"
        "按钮或特殊 GUI 才用 click。"
    )
    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[str, "move/click/write_book"] = "move",
        from_slot: Annotated[int | None, "move 源槽位"] = None,
        to_slot: Annotated[int | None, "move 目标槽位"] = None,
        count: Annotated[int | None, "move 数量；省略表示整组"] = None,
        slot: Annotated[int | None, "click 槽位"] = None,
        mouse_button: Annotated[int, "click 鼠标键：0 左键、1 右键"] = 0,
        mode: Annotated[int, "click 模式：0 普通、1 shift、2 数字键等"] = 0,
        item_slot: Annotated[int | None, "write_book 的背包槽位"] = None,
        pages: Annotated[list[str] | None, "write_book 的页面文本"] = None,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行精确窗口操作。"""
        action_norm = action.strip().lower()
        if action_norm not in _VALID_ACTIONS:
            return False, f"无效 action，应为 {'/'.join(_VALID_ACTIONS)}"
        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "move":
            if from_slot is None or to_slot is None:
                return False, "move 需要 from_slot 和 to_slot"
            args.update(from_slot=from_slot, to_slot=to_slot)
            if count is not None:
                args["count"] = count
        elif action_norm == "click":
            if slot is None:
                return False, "click 需要 slot"
            args.update(slot=slot, mouse_button=mouse_button, mode=mode)
        else:
            if item_slot is None or not pages:
                return False, "write_book 需要 item_slot 和非空 pages"
            args.update(item_slot=item_slot, pages=pages)
        return await call_bridge_rpc("item_transfer", args, "物品转移失败")