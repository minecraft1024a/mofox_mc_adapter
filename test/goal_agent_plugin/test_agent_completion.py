"""MC Goal Agent 显式完成协议测试。"""

from __future__ import annotations

from collections.abc import Iterator
from time import time
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest

from plugins.mc_goal_agent.components.agent import MCGoalAgent
from plugins.mc_goal_agent.components.completion import CompleteGoalTool
from plugins.mc_goal_agent.components.models import GoalRecord, GoalState
from src.core.components.base.tool import BaseTool
from src.kernel.llm import ToolCall


class _FakeResponse:
    """提供 ReAct 循环所需最小接口的 LLM 响应。"""

    def __init__(
        self,
        *,
        message: str = "",
        calls: list[ToolCall] | None = None,
        next_response: _FakeResponse | None = None,
    ) -> None:
        self.message = message
        self.call_list = calls or []
        self.next_response = next_response
        self.payloads: list[Any] = []

    def __await__(self) -> Iterator[str]:
        async def _consume() -> str:
            return self.message

        return _consume().__await__()

    def add_payload(self, payload: Any) -> None:
        """记录工具结果 payload。"""

        self.payloads.append(payload)

    async def send(self, stream: bool = False) -> _FakeResponse:
        """返回预设的下一轮响应。"""

        assert stream is False
        if self.next_response is None:
            raise AssertionError("测试未配置下一轮响应")
        return self.next_response


class _FakeRequest:
    """返回预设响应的最小 LLMRequest。"""

    def __init__(self, response: _FakeResponse) -> None:
        self.response = response
        self.payloads: list[Any] = []

    def add_payload(self, payload: Any) -> None:
        """记录输入 payload。"""

        self.payloads.append(payload)

    async def send(self, stream: bool = False) -> _FakeResponse:
        """返回首轮响应。"""

        assert stream is False
        return self.response


def _build_record() -> GoalRecord:
    """构造运行中的测试目标。"""

    now = time()
    return GoalRecord(
        goal_id="goal_test",
        stream_id="stream_test",
        platform="minecraft",
        objective="收集一块圆石",
        state=GoalState.RUNNING,
        created_at=now,
        updated_at=now,
        max_steps=3,
    )


async def _run_with_response(
    monkeypatch: pytest.MonkeyPatch,
    response: _FakeResponse,
    plugin: Any | None = None,
) -> tuple[bool, str, GoalRecord, AsyncMock, MCGoalAgent]:
    """使用假 LLM 响应运行目标循环。"""

    agent = MCGoalAgent(
        stream_id="stream_test",
        plugin=plugin if plugin is not None else SimpleNamespace(config=None),
    )
    request = _FakeRequest(response)
    monkeypatch.setattr(
        "plugins.mc_goal_agent.components.agent.llm_api.get_model_set_by_task",
        lambda _task: [],
    )
    monkeypatch.setattr(agent, "create_llm_request", lambda **_kwargs: request)
    store = AsyncMock()
    record = _build_record()

    success, conclusion = await agent._run_react_loop(record, store)
    return success, conclusion, record, store, agent


def test_complete_goal_tool_schema_is_private_completion_contract() -> None:
    """完成工具 schema 应明确要求 success 和 conclusion。"""

    schema = CompleteGoalTool.to_schema()["function"]

    assert schema["name"] == "tool-complete_goal"
    assert set(schema["parameters"]["required"]) == {"success", "conclusion"}
    assert MCGoalAgent.usables == [CompleteGoalTool]
    assert MCGoalAgent.associated_types == ["text"]


@pytest.mark.asyncio
async def test_complete_goal_tool_rejects_invalid_runtime_types() -> None:
    """完成工具应把错误参数类型转换为结构化失败。"""

    tool = CompleteGoalTool(plugin=MagicMock())

    success, result = await tool.execute(
        success=cast(Any, "true"),
        conclusion="已完成",
    )
    assert success is False
    assert result == {"error": "success 必须是布尔值"}

    success, result = await tool.execute(
        success=True,
        conclusion=cast(Any, None),
    )
    assert success is False
    assert result == {"error": "conclusion 必须是字符串"}


@pytest.mark.asyncio
async def test_plain_text_does_not_complete_goal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """包含“完成”的普通文本也不能被猜成成功。"""

    success, conclusion, record, store, _agent = await _run_with_response(
        monkeypatch,
        _FakeResponse(message="任务尚未完成，我还需要继续寻找。"),
    )

    assert success is False
    assert "complete_goal" in conclusion
    assert record.steps[-1].thought == "任务尚未完成，我还需要继续寻找。"
    store.save.assert_awaited_once_with(record)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("declared_success", "expected_success", "conclusion"),
    [
        (True, True, "已收集一块圆石"),
        (False, False, "附近没有圆石且无法移动"),
    ],
)
async def test_complete_goal_call_ends_with_declared_state(
    monkeypatch: pytest.MonkeyPatch,
    declared_success: bool,
    expected_success: bool,
    conclusion: str,
) -> None:
    """单独调用完成工具时应按结构化参数结束目标。"""

    call = ToolCall(
        id="complete_1",
        name="tool-complete_goal",
        args={"success": declared_success, "conclusion": conclusion},
    )

    success, result, record, store, agent = await _run_with_response(
        monkeypatch,
        _FakeResponse(calls=[call]),
    )

    assert success is expected_success
    assert result == conclusion
    assert record.steps[-1].tool_calls[0]["name"] == "tool-complete_goal"
    store.save.assert_awaited_once_with(record)
    assert not hasattr(agent.execute_local_usable, "await_count")


@pytest.mark.asyncio
async def test_complete_goal_must_not_mix_with_action_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """完成声明与动作混用时不得继续改变世界状态。"""

    calls = [
        ToolCall(
            id="complete_1",
            name="tool-complete_goal",
            args={"success": True, "conclusion": "已经完成"},
        ),
        ToolCall(id="action_1", name="tool-get_status", args={}),
    ]

    agent = MCGoalAgent(
        stream_id="stream_test",
        plugin=SimpleNamespace(config=None),
    )
    execute_usable = AsyncMock()
    monkeypatch.setattr(agent, "execute_local_usable", execute_usable)
    request = _FakeRequest(_FakeResponse(calls=calls))
    monkeypatch.setattr(
        "plugins.mc_goal_agent.components.agent.llm_api.get_model_set_by_task",
        lambda _task: [],
    )
    monkeypatch.setattr(agent, "create_llm_request", lambda **_kwargs: request)
    store = AsyncMock()
    record = _build_record()

    success, conclusion = await agent._run_react_loop(record, store)

    assert success is False
    assert "必须单独调用" in conclusion
    assert record.steps[-1].tool_calls[1]["name"] == "tool-get_status"
    store.save.assert_awaited_once_with(record)
    execute_usable.assert_not_awaited()


@pytest.mark.asyncio
async def test_action_result_continues_to_explicit_completion_without_new_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """动作结果应在同一次 Agent 执行中续发并接收完成调用。"""

    completion_response = _FakeResponse(
        calls=[
            ToolCall(
                id="complete_1",
                name="tool-complete_goal",
                args={"success": True, "conclusion": "确认背包已有一块圆石"},
            )
        ]
    )
    action_response = _FakeResponse(
        calls=[ToolCall(id="action_1", name="tool-view_inventory", args={})],
        next_response=completion_response,
    )
    agent = MCGoalAgent(
        stream_id="stream_test",
        plugin=SimpleNamespace(config=None),
    )
    request = _FakeRequest(action_response)
    monkeypatch.setattr(
        "plugins.mc_goal_agent.components.agent.llm_api.get_model_set_by_task",
        lambda _task: [],
    )
    monkeypatch.setattr(agent, "create_llm_request", lambda **_kwargs: request)

    async def _execute_usable(usable_name: str, **kwargs: Any) -> tuple[bool, Any]:
        if usable_name == "tool-view_inventory":
            return True, {"cobblestone": 1}
        assert usable_name == "tool-complete_goal"
        return True, kwargs

    monkeypatch.setattr(agent, "execute_local_usable", _execute_usable)
    store = AsyncMock()
    record = _build_record()

    success, conclusion = await agent._run_react_loop(record, store)

    assert success is True
    assert conclusion == "确认背包已有一块圆石"
    assert [step.tool_calls[0]["name"] for step in record.steps] == [
        "tool-view_inventory",
        "tool-complete_goal",
    ]
    assert store.save.await_count == 2


@pytest.mark.asyncio
async def test_progress_notification_respects_plugin_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """进度通知应使用插件配置中的开关与步数间隔。"""

    completion_response = _FakeResponse(
        calls=[
            ToolCall(
                id="complete_1",
                name="tool-complete_goal",
                args={"success": True, "conclusion": "完成"},
            )
        ]
    )
    action_response = _FakeResponse(
        calls=[ToolCall(id="action_1", name="tool-view_inventory", args={})],
        next_response=completion_response,
    )
    plugin = SimpleNamespace(
        config=SimpleNamespace(
            agent=SimpleNamespace(progress_notify=True, progress_interval=1)
        )
    )
    agent = MCGoalAgent(stream_id="stream_test", plugin=plugin)
    request = _FakeRequest(action_response)
    monkeypatch.setattr(
        "plugins.mc_goal_agent.components.agent.llm_api.get_model_set_by_task",
        lambda _task: [],
    )
    monkeypatch.setattr(agent, "create_llm_request", lambda **_kwargs: request)
    monkeypatch.setattr(
        agent,
        "execute_local_usable",
        AsyncMock(
            side_effect=[(True, {}), (True, {"success": True, "conclusion": "完成"})]
        ),
    )
    notify = AsyncMock()
    monkeypatch.setattr(agent, "_notify_progress", notify)

    success, conclusion = await agent._run_react_loop(_build_record(), AsyncMock())

    assert success is True
    assert conclusion == "完成"
    notify.assert_awaited_once()

    plugin.config.agent.progress_notify = False
    agent = MCGoalAgent(stream_id="stream_test", plugin=plugin)
    request = _FakeRequest(action_response)
    monkeypatch.setattr(agent, "create_llm_request", lambda **_kwargs: request)
    monkeypatch.setattr(
        agent,
        "execute_local_usable",
        AsyncMock(
            side_effect=[(True, {}), (True, {"success": True, "conclusion": "完成"})]
        ),
    )
    notify = AsyncMock()
    monkeypatch.setattr(agent, "_notify_progress", notify)

    await agent._run_react_loop(_build_record(), AsyncMock())

    notify.assert_not_awaited()


@pytest.mark.asyncio
async def test_dynamic_tool_executes_with_owning_plugin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """动态收集的跨插件工具应使用其所属插件实例执行。"""

    class OwnedTool(BaseTool):
        """测试用跨插件工具。"""

        name = "owned_tool"
        description = "owned"
        _plugin_ = "mc_tools"

        async def execute(self) -> tuple[bool, str]:
            """返回测试结果。"""

            return True, "ok"

    agent_plugin = MagicMock(name="agent_plugin")
    owner_plugin = MagicMock(name="owner_plugin")
    agent = MCGoalAgent(stream_id="stream_test", plugin=agent_plugin)
    monkeypatch.setattr(agent, "_get_all_usables", lambda: [OwnedTool])
    get_plugin = MagicMock(return_value=owner_plugin)
    monkeypatch.setattr(
        "src.app.plugin_system.api.plugin_api.get_plugin",
        get_plugin,
    )
    execute = AsyncMock(return_value=(True, "ok"))
    monkeypatch.setattr(
        "src.app.plugin_system.api.llm_api.exec_llm_usable",
        execute,
    )

    success, result = await agent.execute_local_usable("tool-owned_tool")

    assert success is True
    assert result == "ok"
    get_plugin.assert_called_once_with("mc_tools")
    assert execute.await_args.kwargs["plugin"] is owner_plugin
