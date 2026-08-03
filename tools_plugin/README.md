# MC Tools (Neo-MoFox 插件)

Minecraft 平台专属 LLM 工具集，提供 27 个工具，覆盖原版生存玩家的移动、
采集、合成、生存、实体、容器、工作站、观察与通信操作。

## 架构

```
┌──────────────────┐   service_api   ┌──────────────────┐   RPC    ┌─────────────┐
│  mc_tools 插件   │ ──────────────> │  mc_adapter 插件 │ ───────> │  mc_bridge  │
│  (BaseTool 子类) │   get_service  │  MCBridgeService │  ws/json │  (mineflayer)│
└──────────────────┘                 └──────────────────┘          └─────────────┘
```

- **mc_tools**（本插件）：只做"编排"——把 LLM 意图转译为 bridge RPC 调用，
  再把结果格式化回 LLM 可读的文本/字典。不持有运行时状态。
- **mc_adapter**（强依赖）：提供 `MCBridgeService`，封装 `send_adapter_command`
  通道。本插件通过 `service_api.get_service("mc_adapter:service:mc_bridge")`
  软查找；未就绪时返回友好错误。
- **mc_bridge**（Node.js）：mineflayer bridge，所有 RPC 处理器在
  `server/src/tools/<name>.ts` 中自包含实现，直接调用 mineflayer API。

## 平台约束

所有工具 `associated_platforms = ["minecraft"]`，仅在 MC 平台聊天流中可用。
其他平台（QQ/群等）不会注册，避免误触发。

## 安装

本插件通过符号链接方式部署到 Neo-MoFox 插件目录：

```bash
# 从 Neo-MoFox 根目录
ln -s /path/to/mc_adapter/tools_plugin plugins/mc_tools
```

**强依赖** `mc_adapter` 插件已加载（adapter + service）。若未加载，所有工具
调用会返回 "MC bridge 服务未就绪" 错误。

无额外 Python 依赖（仅使用 Neo-MoFox 主依赖）。

## 提供的工具

| 工具名             | bridge RPC         | 作用                                         |
| ------------------ | ------------------ | -------------------------------------------- |
| `follow_player`    | `follow_player`    | 让 bot 跟随指定玩家（start/stop/status）    |
| `get_status`       | `get_status`       | 查询 bot 当前状态（生命/饥饿/位置/经验等）  |
| `view_inventory`   | `view_inventory`   | 查看背包/装备/手持物品                       |
| `get_surroundings` | `get_surroundings` | 查看周围方块与实体（玩家/怪物/掉落物）       |
| `break_block`      | `break_block`      | 破坏指定坐标方块（dig/can_dig/stop）         |
| `goto_position`    | `goto_position`    | 寻路到指定坐标（goto/stop/status）          |
| `craft_item`       | `craft_item`       | 合成指定物品（craft/recipes/find_table）    |
| `attack_entity` | `attack_entity` | 攻击实体 |
| `interact_entity` | `interact_entity` | 右键、使用物品、骑乘和离开实体 |
| `activate_block` | `activate_block` | 激活门、按钮、拉杆等方块 |
| `use_item` | `use_item` | 使用、蓄力释放或停止使用手持物品 |
| `place_block` | `place_block` | 放置手持方块 |
| `equip_item` | `equip_item` | 手持、穿戴和卸下物品 |
| `drop_item` | `drop_item` | 丢弃物品 |
| `set_controls` | `set_controls` | 移动、跳跃、冲刺和潜行按键 |
| `look_at` | `look_at` | 看向坐标或实体 |
| `run_command` | `run_command` | 执行有权限的服务器命令 |
| `container_action` | `container_action` | 容器打开、查看、存入和取出 |
| `sleep_action` | `sleep_action` | 睡觉和醒来 |
| `swing_arm` | `swing_arm` | 挥动主手或副手 |
| `item_transfer` | `item_transfer` | 精确槽位转移、窗口点击和写书 |
| `survival_action` | `survival_action` | 进食、钓鱼和生存状态（死亡自动重生） |
| `advanced_entity_action` | `advanced_entity_action` | 精确实体交互、实体放置和载具控制 |
| `workstation_action` | `workstation_action` | 熔炉、附魔、铁砧、交易和通用工作站 |
| `player_action` | `player_action` | 鞘翅、绝对视角、快捷栏和告示牌 |
| `observation_action` | `observation_action` | 状态、准星、玩家、计分板和队伍 |
| `communication_action` | `communication_action` | 聊天、私聊、补全、等待消息和资源包 |

工作站使用两层接口：熔炉、附魔台、铁砧和村民交易由
`workstation_action` 提供高层完成语义；切石机、织布机、锻造台、制图台、
砂轮、酿造台、信标等先用 `workstation_action open/status` 获取窗口，再用
`item_transfer move/click` 操作真实槽位，最后 `workstation_action close`。

Java 26.2 的操作映射和连接支持边界见
[JAVA_26_2_COMPATIBILITY.md](../JAVA_26_2_COMPATIBILITY.md)。

## 配置

配置文件位于 `config/plugins/mc_tools/config.toml`，首次加载时自动生成。

```toml
[plugin]
enabled = true

[tools]
enabled = true   # 工具总开关；关闭后所有工具都不注册

[tools.follow_player]
enabled = true

[tools.get_status]
enabled = true

[tools.view_inventory]
enabled = true

[tools.get_surroundings]
enabled = true

[tools.break_block]
enabled = true

[tools.goto_position]
enabled = true

[tools.craft_item]
enabled = true

[tools.item_transfer]
enabled = true

[tools.survival_action]
enabled = true

[tools.advanced_entity_action]
enabled = true

[tools.workstation_action]
enabled = true

[tools.player_action]
enabled = true

[tools.observation_action]
enabled = true

[tools.communication_action]
enabled = true
```

各工具受 `tools.enabled` 总开关与对应分项开关双重控制。关闭后 bridge RPC
仍可被代码直接调用，开关仅决定是否暴露给 LLM 自动调用。

## Bridge RPC 表

| method             | args                                          | 返回 result                                          |
| ------------------ | --------------------------------------------- | ---------------------------------------------------- |
| `follow_player`    | `{action, username?, range?}`                 | `{following, target, range, ...}`                   |
| `get_status`       | `{}`                                          | `{online, username, health, food, position, ...}`   |
| `view_inventory`   | `{}`                                          | `{held_item, armor, inventory, free_slots, ...}`    |
| `get_surroundings` | `{radius?, block_filter?, entity_filter?}`    | `{center, radius, blocks[], entities[]}`            |
| `break_block`      | `{action, x?, y?, z?, force_look?}`           | `{broken, position, name, dig_time_ms}`             |
| `goto_position`    | `{action, x?, y?, z?, range?, mode?}`         | `{going, target, range, mode, ...}`                 |
| `craft_item`       | `{action, item?, count?, crafting_table?, radius?}` | `{crafted, item_id, count, used_table, ...}`  |
| `item_transfer` | `{action, from_slot?, to_slot?, count?, ...}` | `{moved/clicked/written, ...}` |
| `survival_action` | `{action, timeout_ms?}` | `{fishing, outcome, health, food, ...}` |
| `advanced_entity_action` | `{action, id?, x?, y?, z?, ...}` | `{entity/vehicle, ...}` |
| `workstation_action` | `{action, x?, y?, z?, item?, ...}` | `{window/item/trades, ...}` |
| `player_action` | `{action, yaw?, pitch?, slot?, ...}` | `{yaw/pitch/held, ...}` |
| `observation_action` | `{action, max_distance?}` | `{status/block/entity/players, ...}` |
| `communication_action` | `{action, message?, patterns?, ...}` | `{sent/message/matches, ...}` |

bridge 端这些 RPC 总是注册，开关仅在 Python 端控制是否暴露给 LLM。
