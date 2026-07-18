# MC Adapter

Neo-MoFox 的 Minecraft 适配器，分两个独立子项目：

```
mc_adapter/
├── server/    # Node.js + mineflayer 桥接进程（连 MC 服务器）
└── client/    # Python Neo-MoFox 插件（连 Neo-MoFox 核心）
```

## 数据流

```
Minecraft Server  <──MC 协议──>  mineflayer bot  <──WebSocket/JSON──>  Neo-MoFox mc_adapter
                     (server/)                                          (client/)
```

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

### 2. 部署 client（Neo-MoFox 插件）

```bash
# 在 Neo-MoFox 根目录
ln -s /path/to/mc_adapter/client plugins/mc_adapter
```

Neo-MoFox 启动后会自动加载 `mc_adapter` 插件，并在首次启动时生成
`config/plugins/mc_adapter/config.toml`。详见 [client/README.md](client/README.md)。

### 3. v1 能力

- ✅ Bot 加入游戏（offline / microsoft 认证）
- ✅ 接收公共聊天并送入 Neo-MoFox 核心
- ✅ 接收私聊（whisper）作为聊天处理
- ✅ 接收玩家加入/离开系统消息
- ✅ 通过 Neo-MoFox 触发 Bot 发送公共聊天

### 4. 为未来工具调用做准备

bridge 暴露通用 `rpc` 通道，新增能力只需在 `server/src/index.ts` 的 `HANDLERS`
表中登记方法；Python 侧通过 `MCBridgeService.call_rpc(method, args)` 或
`adapter_api.send_adapter_command(...)` 直接调用，无需改协议层。

详见 [client/README.md#为未来工具调用做好准备](client/README.md)。
