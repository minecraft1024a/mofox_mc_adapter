# Java 26.2 兼容与操作覆盖

## 结论

操作层已经覆盖 Java 26.2 原版生存玩家能够执行的动作，但当前不能声明
Mineflayer 已支持连接 Java 26.2 服务器。

本地安装的 `minecraft-data 3.112.0` 包含 26.2 的协议元数据：

- Minecraft 版本：`26.2`
- 协议号：`776`
- 数据版本：`4903`

但该包没有 `data/pc/26.2` 完整数据目录，运行
`require('minecraft-data')('26.2')` 返回 `null`。完整可加载数据最高到 `26.1`。
因此把 `server/config.json` 的 `minecraft.version` 改成 `26.2` 会在注册表加载阶段
失败，不能用 26.1 数据静默回退，因为 26.2 新增注册项且协议注册表安全性未验证。

## 26.2 操作映射

| 26.2/继承机制 | 可调用操作 |
| --- | --- |
| 长矛蓄力与释放 | `equip_item` 装备；`use_item(use, hold_ms)` 蓄力后发送释放包 |
| 鹦鹉螺一般交互、喂食、骑乘 | `interact_entity activate/use_on/mount/dismount` |
| 鹦鹉螺装备窗口 | `workstation_action open(entity_id)` + `item_transfer` |
| 硫磺史莱姆/硫磺方块一般交互 | `interact_entity` / `activate_block` / `break_block` |
| 金蒲公英对实体使用 | 装备后 `interact_entity use_on` |
| 船、盔甲架等实体物品放置 | `advanced_entity_action place_entity` |
| 骑乘载具控制 | `interact_entity mount` + `advanced_entity_action vehicle_move` |
| 熔炉、烟熏炉、高炉 | `workstation_action furnace_*` |
| 附魔台、铁砧、村民交易 | `workstation_action enchant_*` / `anvil_*` / `trades` / `trade` |
| 其他标准工作站 | `workstation_action open/status` + `item_transfer move/click` |

一般实体交互由服务器根据手持物品和实体状态决定，因此喂食、繁殖、驯服、
挤奶、剪毛、上鞍、染色、命名牌等不需要为每个物品创建单独 RPC，统一使用
`equip_item` 加 `interact_entity activate/use_on`，并用 `view_inventory`、
`get_surroundings` 或 `observation_action` 验证结果。

## 生存操作范围

当前 27 个 LLM 工具覆盖：

- 观察、移动、寻路、视角、跳跃、冲刺、潜行、游泳控制和鞘翅起飞。
- 挖掘、放置、激活方块、攻击、手持物品使用与蓄力释放。
- 背包、装备、丢弃、容器、精确槽位、写书和告示牌。
- 2x2/工作台合成、熔炼、附魔、铁砧、交易和所有通用工作站窗口。
- 实体右键、物品作用、精确点击、实体放置、骑乘和载具控制。
- 进食、喝药、钓鱼、睡眠、聊天、私聊和资源包响应（死亡后 mineflayer 自动重生）。

创造模式直接改背包、命令方块配置和管理员协议操作不属于原版生存动作；
具备权限的服务器命令可通过 `run_command` 执行。

## 高层工具(4)

四款高层任务工具(goto_nearest / collect_item / explore_area / do_task)
由 `server/src/task_scheduler.ts` 的中央 FIFO 调度器统一管理:

| 工具 | 操作 | 与 26.2 的关系 |
| --- | --- | --- |
| `goto_nearest` | goto/stop/status | 寻路目标为方块或实体,与 26.2 协议无关 |
| `collect_item` | collect/stop/status | 依赖 playerCollect 事件(协议包) |
| `explore_area` | start/stop/status | 随机探索点由 pathfinder 寻路 |
| `do_task` | start/stop/status | 挖掘计数依赖 diggingCompleted(协议包),挖掘中止不计 |

- 同一时刻只有一个任务在运行(纯 FIFO 排队);`stop` 停止当前任务并立即
  启动队列中的下一个;`cancel` 仅移除未开始的任务。
- `quit()` 时调度器以 `bot_disconnected` 终止运行中任务并清空队列;意外掉线('end')仅 goto/explore 经 waitGotoDone 以 `bot_disconnected` 结束,collect/do_task 依靠各自超时兜底。
- 26.2 连接阻塞器与既有工具相同:仍需
  `require('minecraft-data')('26.2') !== null` 验证通过后才能实机验证
  上述事件在新协议版本下的行为。

## 解除连接阻塞

满足以下任一条件后才能启用并验证 26.2 连接：

1. PrismarineJS 发布包含完整 `data/pc/26.2` 的 `minecraft-data` 版本，并且
   对应 `mineflayer`/`minecraft-protocol` 支持协议 776。
2. 使用 Java 25 运行本地 `26.2.jar` 的官方数据生成器，再按 PrismarineJS
   生成管线构建和验证完整 26.2 注册表数据。

本机审计时默认 Java 为 17，而 Minecraft 26.2 需要 Java 25，因此尚未执行
本地数据生成。升级上游数据后必须先验证
`require('minecraft-data')('26.2') !== null`，再修改运行配置并进行实机 RPC 测试。