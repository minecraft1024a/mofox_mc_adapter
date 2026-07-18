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

## 扩展 RPC（为未来工具调用预留）

在 `src/index.ts` 的 `HANDLERS` 表中注册新的 `method` 即可。
新增方法后，Python 端通过 `MCBridgeService.call_rpc(method, args)` 直接调用，
无需修改协议层。

示例：

```ts
const HANDLERS: Record<string, RpcHandler> = {
  // ... 已有方法
  move_to: async (bot, args) => {
    const { x, y, z } = args as { x: number; y: number; z: number };
    // await bot.pathfinder.goto(...)  // 实际实现需装 mineflayer-pathfinder
    return { arrived: true, x, y, z };
  },
};
```
