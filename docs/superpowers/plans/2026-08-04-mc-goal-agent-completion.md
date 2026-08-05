# MC Goal Agent Explicit Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 Agent 私有 `complete_goal` 工具替换自然语言关键词终止，并确保 Goal Agent 满足框架注册与部署约束。

**Architecture:** 保留现有 `MCGoalAgent` 有界 ReAct 循环、`GoalAgentManager` 后台调度和持久化。新增不注册到全局组件表的 `CompleteGoalTool`，将其加入 Agent 私有 usables；循环拦截该调用并返回结构化成功或失败结论。

**Tech Stack:** Python 3.11、Neo-MoFox BaseAgent/LLMUsable、pytest、Ruff。

## Global Constraints

- 所有新增函数和方法必须有类型注解及 Google 风格文档字符串。
- 不新增第三方依赖，不修改 Neo-MoFox 核心加载器。
- `complete_goal` 必须仅对 `MCGoalAgent` 内部请求可见。

---

### Task 1: 显式完成工具与循环协议

**Files:**
- Create: `goal_agent_plugin/components/completion.py`
- Modify: `goal_agent_plugin/components/agent.py`
- Test: `test/goal_agent_plugin/test_agent_completion.py`

**Interfaces:**
- Produces: `CompleteGoalTool.execute(success: bool, conclusion: str) -> tuple[bool, dict[str, object]]`
- Produces: `MCGoalAgent.associated_types = ["text"]`
- Consumes: `LLMResponse.call_list`、`ToolCall.name/args` 和既有 `execute_local_usable()`。

- [ ] **Step 1: 编写失败测试**

覆盖 `CompleteGoalTool.to_schema()`、无工具文本失败、显式成功、显式失败和混用拒绝。

- [ ] **Step 2: 运行测试确认旧实现失败**

Run: `uv run pytest plugins/mofox_mc_adapter/test/goal_agent_plugin/test_agent_completion.py -q --no-cov`

Expected: 因 `CompleteGoalTool` 不存在或旧关键词逻辑而失败。

- [ ] **Step 3: 实现最小完成工具**

```python
class CompleteGoalTool(BaseTool):
    name = "complete_goal"
    description = "结束当前 Minecraft 目标代理任务。"

    async def execute(
        self,
        success: Annotated[bool, "目标是否已成功达成"],
        conclusion: Annotated[str, "成果摘要或失败原因"],
    ) -> tuple[bool, dict[str, object]]:
        normalized = conclusion.strip()
        if not normalized:
            return False, {"error": "conclusion 不能为空"}
        return True, {"success": success, "conclusion": normalized}
```

- [ ] **Step 4: 将工具注入并拦截终止调用**

把 `CompleteGoalTool` 加入 `MCGoalAgent.usables`，补
`associated_types = ["text"]`，删除 `_looks_complete()`。无调用和混用均返回协议失败；
单独完成调用解析 `success` 与 `conclusion` 后结束。

- [ ] **Step 5: 运行聚焦测试**

Run: `uv run pytest plugins/mofox_mc_adapter/test/goal_agent_plugin/test_agent_completion.py -q --no-cov`

Expected: PASS。

### Task 2: 部署和协议文档

**Files:**
- Modify: `goal_agent_plugin/README.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: `plugins/mc_goal_agent` 一级插件发现约束。
- Produces: 明确的部署命令和 `complete_goal` 终止语义。

- [ ] **Step 1: 更新 Goal Agent 文档**

说明框架已有 Agent 原语但无自动 Runner；描述完成工具、无调用失败语义和
`ln -s /path/to/mofox_mc_adapter/goal_agent_plugin plugins/mc_goal_agent` 部署方式。

- [ ] **Step 2: 更新套件快速开始**

在根 README 增加 Goal Agent 第四个子项目及部署步骤。

- [ ] **Step 3: 执行静态检查**

Run: `uv run ruff check plugins/mofox_mc_adapter/goal_agent_plugin plugins/mofox_mc_adapter/test/goal_agent_plugin/test_agent_completion.py`

Expected: PASS。

### Task 3: 最终验证

**Files:**
- Verify: `goal_agent_plugin/components/completion.py`
- Verify: `goal_agent_plugin/components/agent.py`
- Verify: `test/goal_agent_plugin/test_agent_completion.py`

**Interfaces:**
- Consumes: Task 1 和 Task 2 的全部产物。
- Produces: 可复现的测试与检查结果。

- [ ] **Step 1: 运行聚焦测试**

Run: `uv run pytest plugins/mofox_mc_adapter/test/goal_agent_plugin/test_agent_completion.py -q --no-cov`

Expected: PASS。

- [ ] **Step 2: 检查改动文件诊断**

使用编辑器诊断检查所有修改的 Python 文件，确保没有新增错误。

- [ ] **Step 3: 检查差异范围**

确认差异不包含加载器递归扫描、批量工具并发或上一轮 mods 支持的回退。

### Task 4: 生命周期与跨插件执行补全

**Files:**
- Modify: `src/core/components/base/agent.py`
- Modify: `goal_agent_plugin/components/agent.py`
- Modify: `goal_agent_plugin/components/manager.py`
- Test: `test/goal_agent_plugin/test_agent_completion.py`
- Test: `test/goal_agent_plugin/test_manager_lifecycle.py`

**Interfaces:**
- Produces: `GoalAgentManager.start_goal(..., goal_id: str | None = None) -> str`
- Produces: 配置化进度通知和最终结果回送。
- Produces: `BaseAgent.execute_local_usable()` 的 owner plugin 解析。

- [x] **Step 1: 添加生命周期失败测试**

覆盖原 ID 恢复、进度开关与间隔、最终结果回送和跨插件工具 owner。

- [x] **Step 2: 原地恢复持久化目标**

恢复投递传入原 `goal_id`；Agent 加载原记录并从 `len(record.steps)` 继续。

- [x] **Step 3: 接通通知配置与最终结果**

按 `progress_notify`/`progress_interval` 控制进度；Manager 向原流发送终态、结论和步骤数。

- [x] **Step 4: 按组件 owner 执行私有 usable**

组件声明 `_plugin_` 时通过 `plugin_api.get_plugin()` 取得 owner 实例；未声明时使用 Agent 插件。

- [x] **Step 5: 运行聚焦测试**

Run: `uv run pytest plugins/mofox_mc_adapter/test/goal_agent_plugin/test_agent_completion.py plugins/mofox_mc_adapter/test/goal_agent_plugin/test_manager_lifecycle.py -q --no-cov`

Expected: PASS。