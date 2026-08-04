"""高层工具 BaseTool 测试:参数校验 + RPC 透传。"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from tools_plugin.tools.collect_item import CollectItemTool
from tools_plugin.tools.do_task import DoTaskTool
from tools_plugin.tools.explore_area import ExploreAreaTool
from tools_plugin.tools.goto_nearest import GotoNearestTool


# 计划测试逐字保留；BaseTool.__init__ 需要 plugin 参数（无默认值），
# 与根项目测试的 mock_plugin fixture 同款做法，实例化时传入 MagicMock。
def _new_tool(cls):
    """实例化工具：传入 mock plugin（BaseTool 构造器必需）。"""
    return cls(MagicMock())


@pytest.mark.asyncio
async def test_f1_collect_invalid_action() -> None:
    tool = _new_tool(CollectItemTool)
    ok, msg = await tool.execute(action="fly")
    assert ok is False
    assert "无效的 action" in str(msg)


@pytest.mark.asyncio
async def test_f2_goto_empty_target() -> None:
    tool = _new_tool(GotoNearestTool)
    ok, msg = await tool.execute(action="goto", target="")
    assert ok is False
    assert "target" in str(msg)


@pytest.mark.asyncio
async def test_f3_collect_clamp_max_distance() -> None:
    tool = _new_tool(CollectItemTool)
    with patch(
        "tools_plugin.tools.collect_item.call_bridge_rpc",
        new=AsyncMock(return_value=(True, {"raw": "ok"})),
    ) as mock:
        await tool.execute(action="collect", max_distance=100, max_items=100)
    args = mock.await_args.args[1]
    assert args["max_distance"] == 32
    assert args["max_items"] == 16


@pytest.mark.asyncio
async def test_f4_explore_center_zero_not_sent() -> None:
    tool = _new_tool(ExploreAreaTool)
    with patch(
        "tools_plugin.tools.explore_area.call_bridge_rpc",
        new=AsyncMock(return_value=(True, {"raw": "ok"})),
    ) as mock:
        await tool.execute(action="start", center_x=0.0, center_z=0.0)
    args = mock.await_args.args[1]
    assert "center_x" not in args
    assert "center_z" not in args


@pytest.mark.asyncio
async def test_f5_do_task_clamp_count() -> None:
    tool = _new_tool(DoTaskTool)
    with patch(
        "tools_plugin.tools.do_task.call_bridge_rpc",
        new=AsyncMock(return_value=(True, {"raw": "ok"})),
    ) as mock:
        await tool.execute(action="start", target="iron_ore", count=100, max_time=999)
    args = mock.await_args.args[1]
    assert args["count"] == 32
    assert args["max_time"] == 300


@pytest.mark.asyncio
async def test_f6_bridge_not_ready() -> None:
    tool = _new_tool(CollectItemTool)
    with patch(
        "tools_plugin.tools.collect_item.call_bridge_rpc",
        new=AsyncMock(
            return_value=(False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载")
        ),
    ):
        ok, msg = await tool.execute(action="collect")
    assert ok is False
    assert "未就绪" in str(msg)
