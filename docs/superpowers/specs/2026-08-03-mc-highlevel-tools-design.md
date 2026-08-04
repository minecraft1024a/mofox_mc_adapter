# MC 高层工具设计规格(四工具 + 中央调度器)

> **状态:已实现**(实现见计划 [2026-08-03-mc-highlevel-tools](../plans/2026-08-03-mc-highlevel-tools.md),实现提交链 0409126..be81057,文档提交 8f660d0)

- 日期:2026-08-03
- 状态:已批准(设计三节全部经用户确认)
- 范围:`mofox_mc_adapter` 补齐 4 个缺失高层工具:`goto_nearest` / `collect_item` / `explore_area` / `do_task`
- 背景:集成包(MC集成包.zip / mc_tools.mfp)中的同名工具经审计存在严重可靠性缺陷,本设计保留同名并可靠重写。

## 1. 背景与审计结论

集成包中 4 个工具的审计缺陷(已确认):

| 工具 | 缺陷 |
|---|---|
| collect_item | 读取 `entity.entityType?.id`(mineflayer 4.37.1 中 `entityType` 为数值,字段读取错误);假收集计数(等待 400ms 即 +1,无真实拾取验证) |
| goto_nearest | 目标识别错误(实体类型判断错位);模块级 `WeakMap` 状态,重复进入会破坏状态 |
| explore_area | 到达即计数(未验证真实到达);无状态所有权,任何工具可覆盖 pathfinder goal |
| do_task | 挖掘后 400ms 等待即算收集,无真实掉落物验证;stop 无法取消进行中的 `bot.dig`;mined 与 collected 混为一谈 |

4 个工具均存在:**无移动所有权**(任何工具可互相覆盖 pathfinder goal)、**假成功报告**、**断线重连后状态残留**。

## 2. 已批准设计

### 2.1 设计一:MCBot 中央 FIFO 任务调度器

在 `server/src/bot.ts` 新增 `TaskScheduler`,统一接管所有移动类长任务的串行执行:

- **FIFO 队列**:`task_id`(自增)、`queue`、`running` 单任务槽。
- **纯排队(2026-08-03 裁决)**:新任务入队时,若已有 running,则进入队列排队,**不抢占**;running 完成或取消后自动启动队列中的下一个。
- **stop 语义**:`cancel(running)` / stop action 停止当前任务并**立即启动队列中的下一个**(停止当前并立即启动下一项)。
- **disconnect 清空**:bot 掉线时取消全部(running 标记 `bot_disconnected`),队列清空,**不重放**。
- **接入点**:`startGoto` / `startFollowing` 改为通过调度器执行;新增任务类型 `goto_nearest` / `collect_item` / `explore_area` / `do_task` 也走调度器。
- **统一接口**:
  ```ts
  scheduler.enqueue(task: { type: string; run: () => Promise<StopReason>; onCancel?: () => void }): TaskHandle
  scheduler.cancel(taskId: string, reason: StopReason): void
  scheduler.getStatus(): { running: TaskInfo | null; queue: TaskInfo[] }
  scheduler.disconnect(): void  // 全部取消,清空队列
  ```

### 2.2 设计二:四工具可靠语义

**goto_nearest**
- 全局最近目标(非首个匹配),kind 缺省时自动先试 block 再试 entity。
- 排除自身实体(bot.entity.uuid)。
- 搜索范围上限 128,到达半径 range ∈ [0,8]。

**collect_item**
- 真实拾取验证(双通道):
  1. 主通道:监听 mineflayer `playerCollect(collector, collected)` 事件,仅当 `collector === bot.entity` 时计数。
  2. 辅通道:拾取前后对比背包库存(inventory delta),`playerCollect` 事件缺失时(服务器/协议差异)以实际库存增加兜底确认。
- 兜底:目标走进后 3s 内无 `playerCollect` 且 `entityGone` → 记入失败集 `failed`,继续下一个。
- 失败的掉落物实体加入**排除集**,不再重复尝试。
- `max_items`(上限 16)达到即停;`max_distance` 上限 32;超时(约 20s)自动停。

**explore_area**
- 仅在**真实到达**(pathfinder goal_reached)后 `visited_points + 1`;不可达不计数,继续选下一点。
- 受伤且 `auto_stop_on_damage=true` 立即停(`interrupted_by_damage`)。
- 半径上限 64,时长上限 300s;选点通过可注入 RNG 便于测试。

**do_task**
- 仅 `collect_blocks` 类型(挖方块并拾取掉落物),与原 do_task 的其它类型不做兼容承诺。
- **mined 与 collected 分开统计**:`diggingCompleted` → mined+1;`playerCollect` → collected+1。
- 任务完成条件为 `mined >= count`(collected 可小于 mined,如实报告)。
- 挖掘中 stop:先 `bot.stopDigging()` 取消进行中的挖掘,再取消任务。
- 挖不动(需要合适工具)的方块跳过,继续找下一个。

### 2.3 设计三:错误处理与测试矩阵

**stop_reason 枚举(9 种)**

| stop_reason | 场景 |
|---|---|
| `completed` | 任务自然完成 |
| `manual` | 收到 stop action |
| `timeout` | max_time / duration_seconds 到期 |
| `no_target_found` | 搜索范围内找不到目标 |
| `path_unreachable` | pathfinder 3 次重算仍无路径 |
| `pickup_failed` | playerCollect 3s 未触发 + entityGone |
| `cancelled_by_new_task` | 预留:未来支持同类型任务抢占(当前纯排队语义下不触发) |
| `bot_disconnected` | bot 掉线 |
| `interrupted_by_damage` | explore 受伤停止 |

**调度器冲突**:新任务替换旧任务时返回 `status=ok, data={replaced: true, previous_task_id, task_id}`,不返回冲突错误。

**测试矩阵(29 用例)**

| 组 | 内容 | 用例数 |
|---|---|---|
| A 调度器 | 空队立即 running / 排队不立即 / complete 后自动启动 / cancel running 启动下一 / cancel queued 仅移除 / disconnect 清空不重放 / status 三态 | 7 |
| B goto_nearest | auto 先 block / block 未中再 entity / 排除自身 / 找不到 no_target_found / 调度器替换语义 | 5 |
| C collect_item | playerCollect 计数 / 非本人 collector 忽略 / 3s+entityGone 记失败 / max_items 停 / item 过滤 / 超时停 | 6 |
| D explore_area | 到达计数 / 不可达不计数 / 时长停 / 受伤停 / 受伤不停止(auto=false) / RNG 注入选点半径 | 6 |
| E do_task | diggingCompleted→mined / 拾取失败不影响 mined / mined 达 count 停 / cancel 时 diggingAborted 不计 / 无目标 no_target_found | 5 |
| F Python | 无效 action / target 空 / 参数 clamp / center=0 不传 / count clamp / bridge 未就绪 | 6 |

**TDD 实施顺序(7 步)**
1. RED-A → GREEN-A(TaskScheduler 类)→ REFACTOR-A(接入 bot.ts)
2. RED-B → GREEN-B(goto_nearest)
3. RED-C → GREEN-C(collect_item,playerCollect mock)
4. RED-D → GREEN-D(explore_area,RNG 注入)
5. RED-E → GREEN-E(do_task)
6. RED-F → GREEN-F(Python BaseTool)
7. 全量 `npm test` + `ruff check` + `pytest` 验证

## 3. 技术前提(已验证)

- mineflayer `playerCollect(collector: Entity, collected: Entity)` 事件存在(`server/node_modules/mineflayer/index.d.ts:103`),可作真实拾取验证。
- `entityGone(entity)` / `diggingCompleted(block)` / `diggingAborted(block)` 均在 BotEvents 中。
- `bot.ts` 现有 `_gotoState` / `_followState` 独立状态,`startGoto/stopGoto/getGotoState` 存在,调度器在其上封装,不改动既有 RPC 契约。
- `server/src/tools/index.ts` 注册模式:handler 文件 + TOOL_HANDLERS 表登记。
- Python 端契约(来自 mc_tools.mfp 提取):
  - `collect_item`:action collect/stop/status,item/max_distance(8,≤32)/max_items(5,≤16)
  - `goto_nearest`:action goto/stop/status,target/kind/range(2,≤8)/max_distance(64,≤128)
  - `explore_area`:action start/stop/status,center_x/center_z/radius(16,≤64)/duration_seconds(60,≤300)/auto_stop_on_damage
  - `do_task`:action start/stop/status,target/count(5,≤32)/max_time(60,≤300)

## 4. 兼容性

- 保留与集成包相同的工具名、action 语义与参数名,确保旧调用习惯可用。
- bridge RPC 方法总是注册;Python 端按 `tools.<name>.enabled` 开关控制是否暴露给 LLM(默认 true)。
- 新增 `tools_plugin` 内 4 个 BaseTool + config 开关 + manifest 声明。

## 5. 验收标准

1. 29 个测试用例全部 GREEN;`npm test`、`ruff check src/`、`pytest` 全绿。
2. bridge 启动后 4 个新 RPC 方法可调用(离线返回友好错误,不崩溃)。
3. 调度器保证任意时刻至多一个移动任务在跑,新任务正确替换旧任务。
4. 掉线时所有任务取消且不重放。
5. 拾取/挖掘计数全部来自真实事件,无计时器假计数。
