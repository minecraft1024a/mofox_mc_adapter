# MC Goal Agent 显式完成协议设计

## 背景与框架审计

Neo-MoFox 已提供 `BaseAgent`、`agent_api.execute_agent()`、Agent 私有 usables、
统一 usable 执行器、`LLMResponse.send()` 和 `TaskManager`。`BaseAgent` 本身不是
自动 ReAct Runner；连续工具循环由具体 Agent 或 Chatter 实现。因此
`MCGoalAgent` 应保留目标持久化、后台任务和有界 ReAct 循环，并复用框架原语。

现有循环以 `_looks_complete()` 搜索自然语言标志词。该方式会把“任务尚未完成”
误判为成功，也无法可靠区分成功和明确失败。

## 终止协议

新增 Agent 私有 usable `CompleteGoalTool`，schema 名为
`tool-complete_goal`：

```python
async def execute(
    success: Annotated[bool, "目标是否已成功达成"],
    conclusion: Annotated[str, "成果摘要或失败原因"],
) -> tuple[bool, dict[str, object]]
```

该工具只注入 `MCGoalAgent` 的内部 LLM 请求，不加入插件全局组件列表。工具本身
返回规范化参数；ReAct 循环识别调用并直接结束目标，不把它当作 Minecraft 动作。

## 循环规则

1. 正常推进时调用 Minecraft 观察或动作工具。
2. 成功或确认无法完成时，单独调用 `complete_goal`。
3. `success=true` 映射为 `GoalState.COMPLETED`；`success=false` 映射为
   `GoalState.FAILED`。
4. 无工具调用不再猜测文本含义，直接以协议失败结束。
5. 完成工具与动作工具同轮混用时不执行动作，直接以协议失败结束，避免模型在
   声明完成后继续改变世界状态。
6. 达到 `max_steps`、取消和运行时异常仍由框架直接终止。

## 框架集成与部署

`MCGoalAgent` 继续继承 `BaseAgent`，使用
`create_llm_request(with_usables=True)`、`execute_local_usable()`、
`agent_api.execute_agent()` 与 `TaskManager`。补充框架注册要求
`associated_types = ["text"]`。

`goal_agent_plugin` 是适配器套件中的独立插件子项目，与 `client`、
`tools_plugin` 相同。Neo-MoFox 默认只扫描 `plugins/` 一级目录，因此文档必须要求
把该目录链接或复制为 `plugins/mc_goal_agent`，不修改核心加载器做递归发现。

## 验证

- 工具 schema 含 `success` 和 `conclusion`。
- 普通文本（包括“尚未完成”）不能成功结束。
- 显式成功和显式失败分别产生正确结果。
- 完成调用和动作调用混用会被拒绝。
- `associated_types` 满足 Agent 注册校验。
- 运行目标插件聚焦测试和 Ruff 检查。

## 生命周期补全

框架审计发现的生命周期缺口已在后续补全：

- 重启恢复通过 `start_goal(goal_id=...)` 沿用原目标 ID，Agent 读取持久化步骤
   并从剩余步数继续执行。
- `progress_notify` 和 `progress_interval` 直接控制周期进度通知。
- Manager 在成功、失败、取消和异常后向原聊天流回送最终结果。
- `BaseAgent.execute_local_usable()` 根据组件 `_plugin_` 使用所属插件实例执行
   跨插件私有 usable；未注入 owner 的 Agent 内部工具仍使用当前 Agent 插件。

批量工具并发不在本次范围内，现有 Goal Agent 继续按调用顺序逐个执行 MC 工具。