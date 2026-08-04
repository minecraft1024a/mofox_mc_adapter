# MC Adapter

Neo-MoFox 的 Minecraft 适配器套件，分三个子项目：

```
mc_adapter/
├── server/         # Node.js + mineflayer 桥接进程（连 MC 服务器）
├── client/         # Python Neo-MoFox 插件：mc_adapter（适配器 + 服务）
└── tools_plugin/   # Python Neo-MoFox 插件：mc_tools（LLM 工具集）
```

## 数据流

```
Minecraft Server  <──MC 协议──>  mineflayer bot  <──WebSocket/JSON──>  Neo-MoFox
                      (server/)                                          (client/ + tools_plugin/)
```

## 子项目职责

- **server**（bridge）：mineflayer 封装，暴露 WebSocket JSON 协议。基础 RPC
  （ping/get_status/send_chat）+ 工具 RPC（follow_player/view_inventory/
  get_surroundings/break_block/goto_position/craft_item/goto_nearest/
  collect_item/explore_area/do_task）。所有 RPC 处理器
  在 `server/src/tools/<name>.ts` 中自包含实现，直接调用 mineflayer API。
- **client**（mc_adapter 插件）：Neo-MoFox 适配器 + 服务。
  - `MCAdapter`：WebSocket 客户端，桥接 chat/whisper/system_message 事件。
  - `MCBridgeService`：封装 `send_adapter_command` 通道，对外暴露
    send_chat/get_status/ping/call_rpc/follow_player 等稳定方法。
- **tools_plugin**（mc_tools 插件）：MC 平台专属 LLM 工具集。所有工具
  `associated_platforms = ["minecraft"]`，仅在 MC 平台聊天流中可用。
  强依赖 `mc_adapter` 已加载。

## 快速开始

### 1. 启动 server（bridge）

```bash
cd server
npm install
npm run build
cp config.example.json config.json
# 编辑 config.json 填入 MC 服务器信息
npm start
```

详见 [server/README.md](server/README.md)。

### 2. 部署 client（mc_adapter 适配器插件）

```bash
# 在 Neo-MoFox 根目录
ln -s /path/to/mc_adapter/client plugins/mc_adapter
```

Neo-MoFox 启动后会自动加载 `mc_adapter` 插件，并在首次启动时生成
`config/plugins/mc_adapter/config.toml`。详见 [client/README.md](client/README.md)。

### 3. 部署 tools_plugin（mc_tools 工具插件）

```bash
# 在 Neo-MoFox 根目录
ln -s /path/to/mc_adapter/tools_plugin plugins/mc_tools
```

详见 [tools_plugin/README.md](tools_plugin/README.md)。

### 4. v1 能力

- ✅ Bot 加入游戏（offline / microsoft 认证）
- ✅ 接收公共聊天并送入 Neo-MoFox 核心
- ✅ 接收私聊（whisper）作为聊天处理
- ✅ 接收玩家加入/离开系统消息
- ✅ 通过 Neo-MoFox 触发 Bot 发送公共聊天
- ✅ 跟随玩家 / 获取状态 / 查看背包 / 查看周围
- ✅ 破坏方块 / 前往坐标 / 合成物品
- ✅ 前往最近目标 / 收集物品 / 探索区域 / 挖掘任务

### 5. 扩展工具

bridge 暴露通用 `rpc` 通道，新增能力只需：

1. 在 `server/src/tools/` 下创建 `<name>.ts`，`export` 一个 `RpcHandler`，
   完整编排逻辑（含 mineflayer API 调用）自包含在该文件中。
2. 在 `server/src/tools/index.ts` 的 `TOOL_HANDLERS` 表中登记 `method` 名。
3. 在 `tools_plugin/tools/<name>.py` 创建对应 `BaseTool` 子类（设
   `associated_platforms = ["minecraft"]`），并在
   `tools_plugin/plugin.py` + `tools_plugin/config.py` + `manifest.json`
   中按开关注册。

无需改协议层。`MCBridgeService.call_rpc(method, args)` 作为通用逃生舱，
可立即调用任何新方法。
