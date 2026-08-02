"""放置方块工具。

提供给 LLM 的 Tool，用于让 bot 放置手持方块到指定位置。
底层通过 bridge 的 ``place_block`` RPC（由
``server/src/tools/place_block.ts`` 实现），调用 mineflayer 的
``placeBlock`` API。

工具语义：
- 手持方块（由 equip_item 决定），右键点击参考方块的指定面，
  新方块生成在参考方块与该面相邻的位置。
- ``face`` 指定点击参考方块的哪个面：top/bottom/north/south/east/west。

工作流约定：
1. 用 equip_item 装备要放置的方块（如 'oak_planks'、'stone'）。
2. 用 get_surroundings 找到参考方块坐标（放置目标位置的相邻方块）。
3. 调用本工具放置。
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


class PlaceBlockTool(BaseTool):
    """让 MC bot 放置手持方块。"""

    name: str = "place_block"
    description: str = (
        "让 MC bot 放置手持方块到指定位置（右键放置）。\n\n"
        "【参数】\n"
        "- x, y, z：参考方块坐标（新方块会生成在参考方块与 face 相邻的位置）。\n"
        "- face：点击参考方块的哪个面，默认 'top'。\n"
        "  可选：'top'/'bottom'/'north'/'south'/'east'/'west'。\n"
        "  例如要在地面上放方块：face='top'，参考方块是地面方块。\n\n"
        "【使用时机】\n"
        "- 用户说「在这里放个方块」「搭个墙」「放块石头」等时调用。\n\n"
        "【决策规则】\n"
        "1. 先用 equip_item 装备要放置的方块（如 'oak_planks'）。\n"
        "2. 用 get_surroundings 确认目标位置及参考方块。\n"
        "3. 目标位置已有方块时放置会失败，需选其他位置或先挖掉。\n"
        "4. 放置距离约 5 格，过远先 goto_position 靠近。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        x: Annotated[float, "参考方块 x 坐标"] = 0.0,
        y: Annotated[float, "参考方块 y 坐标"] = 0.0,
        z: Annotated[float, "参考方块 z 坐标"] = 0.0,
        face: Annotated[
            str,
            "点击参考方块的面：'top'/'bottom'/'north'/'south'/'east'/'west'，默认 'top'",
        ] = "top",
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行放置方块操作。

        Args:
            x/y/z: 参考方块坐标。
            face: 点击的面。

        Returns:
            (是否成功, 结果)。
        """
        face_norm = (face or "top").strip().lower()
        if face_norm not in ("top", "bottom", "north", "south", "east", "west"):
            return False, f"无效的 face: {face!r}，应为 top/bottom/north/south/east/west"

        service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
        if service is None:
            return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
        bridge_service: "MCBridgeService" = service  # type: ignore[assignment]

        args: dict[str, Any] = {"face": face_norm}
        for name, val in (("x", x), ("y", y), ("z", z)):
            try:
                args[name] = int(val)
            except (TypeError, ValueError):
                return False, f"无效的 {name} 坐标: {val!r}"

        result = await bridge_service.call_rpc("place_block", args)
        status = result.get("status", "error")
        data = result.get("data")
        message = result.get("message", "")

        if status != "ok":
            return False, message or f"放置方块失败: {result}"

        if not isinstance(data, dict):
            return True, {"raw": data}
        return True, data
