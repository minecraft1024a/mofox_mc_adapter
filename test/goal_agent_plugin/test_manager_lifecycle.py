"""MC Goal Agent 管理器生命周期测试。"""

from __future__ import annotations

from time import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from plugins.mc_goal_agent.components import agent as agent_module
from plugins.mc_goal_agent.components.agent import MCGoalAgent
from plugins.mc_goal_agent.components import manager as manager_module
from plugins.mc_goal_agent.components.manager import GoalAgentManager
from plugins.mc_goal_agent.components.models import GoalRecord, GoalState, GoalStep
from plugins.mc_goal_agent.config import MCGoalAgentConfig


def _build_record(state: GoalState = GoalState.RUNNING) -> GoalRecord:
    """构造待恢复的目标记录。"""

    now = time()
    return GoalRecord(
        goal_id="goal_existing",
        stream_id="stream_test",
        platform="minecraft",
        objective="收集圆石",
        state=state,
        created_at=now,
        updated_at=now,
        max_steps=8,
        created_by="tester",
    )


def test_goal_agent_config_exposes_declared_sections() -> None:
    """配置模型应实际暴露插件和 Agent 两个 section。"""

    config = MCGoalAgentConfig()

    assert config.plugin.enabled is True
    assert config.agent.max_steps == 20
    assert config.agent.progress_notify is True
    assert config.agent.progress_interval == 3
    assert config.agent.recover_on_start is True
    assert config.agent.trigger_keyword == "代理完成"


@pytest.mark.asyncio
async def test_start_goal_uses_explicit_goal_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """显式 goal_id 应贯穿任务名称、元数据和运行参数。"""

    manager = GoalAgentManager(MagicMock())
    task_manager = MagicMock()
    task_manager.create_task.return_value = SimpleNamespace(task_id="task_existing")
    monkeypatch.setattr(manager_module, "get_task_manager", lambda: task_manager)

    goal_id = await manager.start_goal(
        stream_id="stream_test",
        objective="收集圆石",
        max_steps=8,
        created_by="tester",
        goal_id="goal_existing",
    )

    assert goal_id == "goal_existing"
    assert manager._running_tasks == {"goal_existing": "task_existing"}
    create_kwargs = task_manager.create_task.call_args.kwargs
    assert create_kwargs["name"] == "mc_goal_agent:goal_existing"
    assert create_kwargs["metadata"]["goal_id"] == "goal_existing"
    create_kwargs["coro"].close()


@pytest.mark.asyncio
async def test_recover_pending_goal_reuses_original_goal_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """恢复任务不得生成新 ID 或遗留旧活动记录。"""

    manager = GoalAgentManager(MagicMock())
    record = _build_record()
    manager._store.list_active = AsyncMock(return_value=[record])
    manager._store.save = AsyncMock()
    start_goal = AsyncMock(return_value=record.goal_id)
    monkeypatch.setattr(manager, "start_goal", start_goal)

    recovered = await manager.recover_pending_goals()

    assert recovered == 1
    assert record.state == GoalState.PENDING
    start_goal.assert_awaited_once_with(
        stream_id=record.stream_id,
        objective=record.objective,
        max_steps=record.max_steps,
        created_by=record.created_by,
        goal_id=record.goal_id,
    )


@pytest.mark.asyncio
async def test_agent_execute_resumes_existing_record(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Agent 应加载原记录并保留已有步骤继续执行。"""

    record = _build_record(GoalState.PENDING)
    record.steps.append(
        GoalStep(
            step_index=0,
            thought="已查看背包",
            timestamp=time(),
        )
    )
    store = MagicMock()
    store.load = AsyncMock(return_value=record)
    store.save = AsyncMock()
    monkeypatch.setattr(agent_module, "GoalStore", lambda: store)
    plugin = SimpleNamespace(config=None)
    agent = MCGoalAgent(stream_id=record.stream_id, plugin=plugin)
    run_loop = AsyncMock(return_value=(True, "已完成"))
    monkeypatch.setattr(agent, "_run_react_loop", run_loop)

    success, result = await agent.execute(
        objective=record.objective,
        max_steps=record.max_steps,
        goal_id=record.goal_id,
        created_by=record.created_by,
    )

    assert success is True
    assert result["goal_id"] == record.goal_id
    assert result["steps"] == 1
    assert record.steps[0].thought == "已查看背包"
    assert record.state == GoalState.COMPLETED
    store.load.assert_awaited_once_with(record.goal_id)
    run_loop.assert_awaited_once_with(record, store)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("success", "state", "state_text"),
    [
        (True, "completed", "目标完成"),
        (False, "failed", "目标失败"),
        (False, "cancelled", "目标取消"),
    ],
)
async def test_run_goal_sends_final_result(
    monkeypatch: pytest.MonkeyPatch,
    success: bool,
    state: str,
    state_text: str,
) -> None:
    """后台目标结束后应向原聊天流回送结构化结论。"""

    manager = GoalAgentManager(MagicMock())
    monkeypatch.setattr(
        manager_module.agent_api,
        "execute_agent",
        AsyncMock(
            return_value=(
                success,
                {
                    "goal_id": "goal_existing",
                    "state": state,
                    "steps": 2,
                    "conclusion": "已收集圆石" if success else "附近无圆石",
                },
            )
        ),
    )
    send_text = AsyncMock()
    monkeypatch.setattr(
        manager_module,
        "send_api",
        SimpleNamespace(send_text=send_text),
        raising=False,
    )

    await manager._run_goal(
        goal_id="goal_existing",
        stream_id="stream_test",
        objective="收集圆石",
        max_steps=8,
        created_by="tester",
    )

    send_text.assert_awaited_once()
    content, stream_id = send_text.await_args.args
    assert state_text in content
    assert "goal_existing" in content
    assert "已收集圆石" in content or "附近无圆石" in content
    assert stream_id == "stream_test"


@pytest.mark.asyncio
async def test_run_goal_sends_failure_when_agent_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Agent 调用异常时也应向原聊天流发送失败通知。"""

    manager = GoalAgentManager(MagicMock())
    manager._store.update_state = AsyncMock()
    monkeypatch.setattr(
        manager_module.agent_api,
        "execute_agent",
        AsyncMock(side_effect=RuntimeError("模型不可用")),
    )
    send_text = AsyncMock()
    monkeypatch.setattr(
        manager_module,
        "send_api",
        SimpleNamespace(send_text=send_text),
    )

    await manager._run_goal(
        goal_id="goal_existing",
        stream_id="stream_test",
        objective="收集圆石",
        max_steps=8,
        created_by="tester",
    )

    send_text.assert_awaited_once_with(
        "[目标失败] #goal_existing\n目标：收集圆石\n执行异常：模型不可用",
        "stream_test",
    )
    manager._store.update_state.assert_awaited_once_with(
        "goal_existing",
        GoalState.FAILED,
        "执行异常: 模型不可用",
    )
