# MC Bridge (服务器端)

基于 [mineflayer](https://github.com/PrismarineJS/mineflayer) 的 Minecraft 桥接进程，
为 Neo-MoFox 的 `mc_adapter` 插件（客户端）提供 WebSocket 协议层。

## 架构

```
Minecraft Server  <--(MC 协议)-->  mineflayer bot  <--(WebSocket/JSON)-->  Neo-MoFox mc_adapter 插件
```

Bridge 进程负责：
- 用 mineflayer 连接 MC 服务器（支持 offline / microsoft 认证）。
- 将 mineflayer 事件归一化为 JSON 消息，通过 WebSocket 推送给 Python 适配器。
- 接收适配器下发的 `send_chat` 与 `rpc` 指令，调用 mineflayer 对应 API。

## 安装与运行

```bash
cd server
npm install
cp config.example.json config.json
# 编辑 config.json 填入 MC 服务器信息
npm run build
npm start
```

需要 Node.js 22 或更高版本。当前依赖包含 `mineflayer`、
`mineflayer-pathfinder` 和 `minecraft-data 3.112.0`。

开发模式（自动重编译）：

```bash
npm run dev      # tsx watch，无需 tsc
# 或
npm run check    # 类型检查，不产出文件
```

## 配置

配置优先级：环境变量 > `config.json` > 内置默认值。
环境变量与 `config.json` 字段对应，例如：

| 环境变量                    | 配置项                            |
| --------------------------- | --------------------------------- |
| `MC_HOST`                   | `minecraft.host`                 |
| `MC_PORT`                   | `minecraft.port`                 |
| `MC_USERNAME`              | `minecraft.username`             |
| `MC_AUTH`                   | `minecraft.auth` (`offline`/`microsoft`) |
| `MC_VERSION`                | `minecraft.version`              |
| `MC_BRIDGE_HOST`           | `bridge.host`                    |
| `MC_BRIDGE_PORT`           | `bridge.port`                    |
| `MC_BRIDGE_SECRET`         | `bridge.secret`                  |
| `MC_RECONNECT_INTERVAL`    | `reconnect.interval`             |
| `MC_RECONNECT_MAX_ATTEMPTS`| `reconnect.max_attempts`          |

## TypeScript 构建产物

- 源码：`src/*.ts`
- 编译输出：`dist/*.js`（`npm run build` 后生成）
- 入口：`dist/index.js`（由 `package.json` 的 `main` 字段指定）

## WebSocket 协议

JSON 文本帧，类型见 `src/types.ts`。简述：

**Bridge → Python**：
- `self_connected` / `self_disconnected`
- `chat` / `whisper` / `system_message`
- `error` / `rpc_response`

**Python → Bridge**：
- `send_chat`
- `rpc`（id + method + args）

## 工具 RPC

工具处理器在 `src/tools/` 中实现并由 `src/tools/index.ts` 注册。除基础状态、
移动、方块、实体和背包 RPC 外，bridge 还提供：

- `survival_action`：进食、钓鱼、生存状态（bot 死亡后 mineflayer 自动重生，无需手动 respawn）。
- `item_transfer`：精确槽位转移、点击和写书。
- `workstation_action`：熔炉、附魔、铁砧、交易和通用窗口。
- `advanced_entity_action`：精确实体交互、实体放置和载具控制。
- `player_action`：鞘翅、视角、快捷栏和告示牌。
- `observation_action`：准星、玩家、状态和计分板观察。
- `communication_action`：聊天、私聊、补全、等待消息和资源包响应。

Python 端通过 `MCBridgeService.call_rpc(method, args)` 调用，无需修改 WebSocket
协议层。Java 26.2 的连接支持状态见
[JAVA_26_2_COMPATIBILITY.md](../JAVA_26_2_COMPATIBILITY.md)。
