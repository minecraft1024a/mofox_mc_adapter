<p align="center">
  <img src="./assets/readme/hero.svg" width="100%"
       alt="MC Adapter — Neo-MoFox 的 Minecraft 适配套件：mineflayer bridge + 适配器 + 27 个 LLM 工具 + 平台专属聊天器">
</p>

<p align="center">
  <a href="https://nodejs.org/"><img alt="Node.js" src="https://img.shields.io/badge/Node.js-22%2B-5BA34A?logo=node.js&logoColor=white"></a>
  <a href="https://www.python.org/"><img alt="Python" src="https://img.shields.io/badge/Python-3-E5533B?logo=python&logoColor=white"></a>
  <a href="https://docs.mofox-sama.com/"><img alt="Neo-MoFox" src="https://img.shields.io/badge/Neo--MoFox-1.2%2B-58A6FF?logo=bookstack&logoColor=white"></a>
  <a href="https://github.com/PrismarineJS/mineflayer"><img alt="mineflayer" src="https://img.shields.io/badge/mineflayer-4-8B6F47?logo=minecraft&logoColor=white"></a>
  <a href="./LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/License-AGPL--3.0-blue?logo=gnu"></a>
</p>

# MC Adapter

Neo-MoFox 的 Minecraft 适配套件。把 Minecraft 服务器接入 Neo-MoFox 聊天框架，让 bot 在生存世界里有手有脚——能聊天、能跟随、能挖矿、能合成、能工作站、能探索任务。

五个子项目各司其职：

```
mc_adapter/
├── server/         # Node.js + mineflayer 桥接进程（连 MC 服务器，暴露 WebSocket JSON）
├── client/         # Neo-MoFox 插件 mc_adapter（适配器 + MCBridgeService）
├── tools_plugin/   # Neo-MoFox 插件 mc_tools（27 个 LLM 工具）
├── goal_agent_plugin/ # Neo-MoFox 插件 mc_goal_agent（长线目标代理）
└── mc_chatter/     # Neo-MoFox 插件 mc_chatter（平台专属聊天器，复用 NDFC 会话）
```

<p align="center">
  <img src="./assets/readme/architecture.svg" width="100%"
       alt="MC Adapter 架构：Minecraft 服务器经 mineflayer bridge 通过 WebSocket JSON 帧连接 Neo-MoFox 的 mc_adapter；mc_tools 通过 call_rpc 调用 27 个工具；mc_chatter 复用 NDFC 会话注入区块上下文">
</p>

## 数据流

```
Minecraft Server  ──MC 协议──▶  mineflayer bot  ──WebSocket/JSON──▶  Neo-MoFox
                      (server/)                                          (client/ + tools_plugin/ + mc_chatter/)
```

- **Bridge → Python**：`self_connected` / `self_disconnected` / `chat` / `whisper` / `system_message` / `error` / `rpc_response`
- **Python → Bridge**：`send_chat` / `rpc`（id + method + args）

---

<p align="center">
  <img src="./assets/readme/section-components.svg" width="100%"
       alt="四个子项目：server、client、tools_plugin、mc_chatter">
</p>

### server（bridge）

基于 [mineflayer](https://github.com/PrismarineJS/mineflayer) 的 Node.js 桥接进程，是整套适配器的"手和脚"。它用 mineflayer 连接 MC 服务器（支持 offline / microsoft 认证），把 bot 事件归一化为 JSON 推送给 Python 侧，同时接收 Python 侧下发的 `send_chat` 与 `rpc` 指令调用 mineflayer API。基础 RPC `ping` / `get_status` / `send_chat` 是协议级能力，工具 RPC 全部在 `server/src/tools/<name>.ts` 中自包含实现并登记到 `TOOL_HANDLERS` 表，bridge 端总是注册全部 RPC，是否暴露给 LLM 由 Python 侧决定。高层任务（`goto_nearest` / `collect_item` / `explore_area` / `do_task`）由 `server/src/task_scheduler.ts` 的中央 FIFO 调度器统一管理，同一时刻只运行一个任务，`stop` 立即切到下一个，`quit()` 时以 `bot_disconnected` 终止运行中任务并清空队列。

### client（mc_adapter 插件）

Neo-MoFox 的 Minecraft 平台适配器与 RPC 服务，是 bridge 与核心之间的"翻译层"。`MCAdapter` 作为 WebSocket 客户端连接 bridge，入站把 bridge 推送的 `chat` / `whisper` / `system_message` / `self_died` 等转译为 `mofox_wire` 的 `MessageEnvelope` 注入核心聊天流（整服视作一个群，group_id 形如 `mc_<host>_<port>`），并按 `type` 派发 `mc_adapter.<type>` 事件到全局事件总线供外部订阅；出站区分两条路径——普通聊天走 `send_chat`，`adapter_command` 段转译为 bridge RPC 调用并等待 `rpc_response` 后回送 `adapter_response` 信封。`MCBridgeService` 封装 `adapter_api.send_adapter_command` 通道，对外暴露 `send_chat` / `get_status` / `ping` / `call_rpc` / `follow_player` 等稳定 async 方法，返回 AdapterManager 风格的 `{status, data, message}` 字典，是其他插件调用 bridge 的推荐入口。

### tools_plugin（mc_tools 插件）

MC 平台专属 LLM 工具集，是 bot 的"技能包"。27 个 `BaseTool` 子类全部 `associated_platforms = ["minecraft"]`，仅在 MC 平台聊天流中注册，避免在其他平台误触发。工具只做"编排"——把 LLM 意图转译为 bridge RPC 调用，再把结果格式化回 LLM 可读的文本/字典，自身不持有运行时状态。覆盖观察移动、方块实体、物品容器、工作站（熔炉/附魔/铁砧/交易/通用窗口）、生存通信与高阶动作（精确实体交互、鞘翅、绝对视角、计分板等）。各工具受 `tools.enabled` 总开关与分项开关双重控制；关闭后 bridge RPC 仍可被代码直接调用，开关仅决定是否暴露给 LLM。强依赖 `mc_adapter` 已加载，通过 `service_api.get_service("mc_adapter:service:mc_bridge")` 软查找，未就绪时返回友好错误而非阻断框架启动。

### mc_chatter（平台专属聊天器）

把原 `mc_tools` 的「区块上下文注入器」独立成完整聊天器，是 bot 的"嘴和脑"。`MCChatter` 复用 NDFC `ConversationSession` 主会话逻辑，每轮循环顶部通过 `MCBridgeService` 拉取当前区块快照，刷新为 stream 私有 `actor` reminder，NDFC `create_request(with_reminder="actor")` 时自动拾取，让 LLM 始终看到 bot 周围的世界。`MCSendTextAction` 重新实现 `send_text`，通过 `send_api.send_text` 走适配器出站路径发送纯文本（MC 没有 reply/at 概念）。`MCPreprocessBypassHandler` 订阅 `neo_default_chatter:preprocess`，以 `weight=3` 先于概率门与 sub_agent 判定执行，MC 平台消息直接放行。强依赖 `mc_adapter`（拉取区块上下文）与 `neo_default_chatter`（提供会话工厂），均通过 `service_api` 软查找，未就绪时 chatter 产出 `Failure` 退出。

### goal_agent_plugin（mc_goal_agent 插件）

Minecraft 长线目标代理，继承框架 `BaseAgent`，使用 `TaskManager` 在后台运行有界 ReAct 循环。Agent 动态收集 MC 平台工具作为私有 usables，并通过私有 `complete_goal` 工具显式结束目标，不依赖自然语言关键词猜测完成状态；同时支持多目标并发、持久化、重启恢复、取消和进度通知。

---

<p align="center">
  <img src="./assets/readme/section-quickstart.svg" width="100%"
       alt="快速开始：三步部署">
</p>

### 1. 启动 server（bridge）

```bash
cd server
npm install
npm run build
cp config.example.json config.json
# 编辑 config.json 填入 MC 服务器信息
npm start
```

需要 Node.js 22 或更高。详见 [server/README.md](server/README.md)。

### 2. 部署 client（mc_adapter 适配器插件）

```bash
# 在 Neo-MoFox 根目录
ln -s /path/to/mc_adapter/client plugins/mc_adapter
```

Neo-MoFox 启动后自动加载 `mc_adapter` 插件，并在首次启动时生成 `config/plugins/mc_adapter/config.toml`。详见 [client/README.md](client/README.md)。

### 3. 部署 tools_plugin、mc_chatter 与 goal_agent_plugin

```bash
# 在 Neo-MoFox 根目录
ln -s /path/to/mc_adapter/tools_plugin plugins/mc_tools
ln -s /path/to/mc_adapter/mc_chatter plugins/mc_chatter
ln -s /path/to/mc_adapter/goal_agent_plugin plugins/mc_goal_agent
```

详见 [tools_plugin/README.md](tools_plugin/README.md)、[mc_chatter/README.md](mc_chatter/README.md) 与 [goal_agent_plugin/README.md](goal_agent_plugin/README.md)。

---

<p align="center">
  <img src="./assets/readme/section-capabilities.svg" width="100%"
       alt="v1 能力与扩展工具">
</p>

### v1 能力

- ✅ Bot 加入游戏（offline / microsoft 认证）
- ✅ 接收公共聊天并送入 Neo-MoFox 核心
- ✅ 接收私聊（whisper）作为聊天处理
- ✅ 接收玩家加入 / 离开系统消息
- ✅ 通过 Neo-MoFox 触发 Bot 发送公共聊天
- ✅ 跟随玩家 / 获取状态 / 查看背包 / 查看周围
- ✅ 破坏方块 / 前往坐标 / 合成物品
- ✅ 前往最近目标 / 收集物品 / 探索区域 / 挖掘任务
- ✅ 工作站（熔炉 / 附魔 / 铁砧 / 交易 / 通用窗口）
- ✅ 平台专属聊天器，每轮自动注入区块上下文
- ✅ 长线目标代理，通过显式完成工具结束有界 ReAct 循环

### 27 个 LLM 工具

| 类别 | 工具 |
| --- | --- |
| 观察移动 | `get_status` · `view_inventory` · `get_surroundings` · `look_at` · `set_controls` |
| 方块实体 | `break_block` · `place_block` · `activate_block` · `attack_entity` · `interact_entity` · `use_item` |
| 物品容器 | `equip_item` · `drop_item` · `item_transfer` · `container_action` |
| 工作站 | `craft_item` · `workstation_action` |
| 生存通信 | `survival_action` · `sleep_action` · `swing_arm` · `run_command` · `communication_action` |
| 高阶动作 | `advanced_entity_action` · `player_action` · `observation_action` · `follow_player` · `goto_position` |

完整工具表与 RPC 参数见 [tools_plugin/README.md](tools_plugin/README.md)。

### 扩展客户端类型（Forge / NeoForge / Fabric / mods）

bridge 默认以 `vanilla` 客户端连接服务器。如需连入要求声明 mod 列表
的服务器，编辑 `server/config.json`：

```jsonc
{
  "minecraft": {
    "client_type": "neoforge",   // vanilla | forge | neoforge | fabric
    "brand": "",                 // 留空则按 client_type 自动选择
    "mods_dir": "mods",          // 相对 server/ 目录，扫描 *.jar 声明 mod 列表
    "forge_mode": false          // 向后兼容：true 时等同 client_type="forge"
  }
}
```

**mods 目录**：`server/mods/`（默认）。把 mod 的 `.jar` 文件放进去即可，
bridge 启动时扫描文件名解析 `modid@version` 并向服务器声明 mod 列表：

| 文件名 | modid | version |
|---|---|---|
| `optifine-1.20.1.jar` | `optifine` | `1.20.1` |
| `fabric-api@0.92.jar` | `fabric-api` | `0.92` |
| `jei.jar` | `jei` | `""` |

目录为空时不声明任何 mod（vanilla 模式可保持为空）。

> ⚠️ **限制**：mineflayer/minecraft-protocol 不内置完整 Forge/Fabric 握手
> 协议，本实现通过 `brand` + custom payload 仅对"检查 mod 是否存在但不
> 校验二进制哈希"的宽松服务器有效。严格校验哈希的服务器会拒绝连接，
> 需要完整 mod 协议库（如 `minecraft-protocol-forge`），超出本项目范围。

### 扩展工具

bridge 暴露通用 `rpc` 通道，新增能力只需：

1. 在 `server/src/tools/` 下创建 `<name>.ts`，`export` 一个 `RpcHandler`，完整编排逻辑（含 mineflayer API 调用）自包含在该文件中。
2. 在 `server/src/tools/index.ts` 的 `TOOL_HANDLERS` 表中登记 `method` 名。
3. 在 `tools_plugin/tools/<name>.py` 创建对应 `BaseTool` 子类（设 `associated_platforms = ["minecraft"]`），并在 `tools_plugin/plugin.py` + `tools_plugin/config.py` + `manifest.json` 中按开关注册。

无需改协议层。`MCBridgeService.call_rpc(method, args)` 作为通用逃生舱，可立即调用任何新方法。

### Java 26.2 兼容

操作层已覆盖 Java 26.2 原版生存玩家能够执行的动作；连接层仍需 `require('minecraft-data')('26.2') !== null` 通过后才能实机验证。详见 [docs/JAVA_26_2_COMPATIBILITY.md](docs/JAVA_26_2_COMPATIBILITY.md)。

---

## 许可证

本项目基于 [GNU Affero General Public License v3.0](./LICENSE) 发布。任何使用、修改与分发须遵守 AGPL-3.0 条款；通过网络提供服务时也必须开放对应源代码。Minecraft 是 Mojang AB 的商标，本项目不与之关联。
