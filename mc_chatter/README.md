# MC Chatter

Minecraft 平台专属聊天器插件，把原 `mc_tools` 的「提示词注入器」
（`MinecraftChunkContextHandler`）独立成完整聊天器：

```
mc_adapter/
├── server/         # Node.js mineflayer bridge
├── client/         # mc_adapter 适配器 + 服务
├── tools_plugin/   # mc_tools LLM 工具集（已移除 context_injector）
└── mc_chatter/     # ← 本插件：MC 专属聊天器
```

## 组件

| 组件 | 类型 | 说明 |
|---|---|---|
| `MCChatter` | chatter | `associated_platforms=["minecraft"]`，复用 NDFC `ConversationSession`，每轮循环顶部刷新区块上下文 reminder |
| `MCSendTextAction` | action | `name="send_text"`，`chatter_allow=["mc_chatter"]`，通过 `send_api.send_text` 走适配器出站路径 |
| `MCPreprocessBypassHandler` | event_handler | 订阅 `neo_default_chatter:preprocess`，MC 平台消息直接放行，`weight=3` |

## 数据流

```
bridge get_chunk_context ──▶ refresh_chunk_reminder ──▶ add_stream_reminder
                                                            │
                                                            ▼
                                          stream:{stream_id}:actor bucket
                                                            │
MCChatter.execute()                                        │
  │                                                        │
  ├─ 每轮循环顶部: refresh_chunk_reminder ──────────────────┘
  │
  ├─ NDFC ConversationSession.execute()
  │    └─ create_request(with_reminder="actor")
  │         └─ LLMContextManager 自动拾取全局 + stream 私有 actor bucket
  │              └─ 区块上下文进入 LLM payload ✅
  │
  └─ LLM 调用 send_text → MCSendTextAction → send_api.send_text
       └─ MCAdapter._send_chat_envelope → bridge WebSocket send_chat
```

## 预处理放行

`MCPreprocessBypassHandler` 订阅 `neo_default_chatter:preprocess`，`weight=3`
先于 NDFC 自带的 `PrivateChatBypassHandler`(2) / `ProbabilityBypassHandler`(1) /
`SubAgentDecisionHandler`(0) 执行：

- `chat_stream.platform == "minecraft"` → `proceed=True` + `STOP`，跳过概率门与 sub_agent 判定
- 其他平台 → `SUCCESS`，NDFC 默认预处理链不受影响

## 依赖

- `mc_adapter`（提供 `MCBridgeService` 拉取区块上下文）— 软查找 `mc_adapter:service:mc_bridge`
- `neo_default_chatter`（提供 `NeoChatterService` 会话工厂）— 软查找 `neo_default_chatter:service:chat_core`

两者均通过 `service_api.get_service` 软查找，未就绪时 chatter 产出 `Failure` 退出，
不会阻断框架启动。

## 部署

```bash
# 在 Neo-MoFox 根目录
ln -s /path/to/mc_adapter/mc_chatter plugins/mc_chatter
```

配置文件在 `config/plugins/mc_chatter/config.toml`，包含 `plugin` 与 `context`
两个节（`context` 参数透传给 bridge `get_chunk_context` RPC）。
