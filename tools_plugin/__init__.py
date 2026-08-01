"""MC Tools - Minecraft 工具插件

独立的 Neo-MoFox 工具插件，封装一系列 Minecraft 平台专属的 LLM 工具：
- 跟随玩家
- 获取当前状态（生命/饥饿/位置/经验等）
- 查看当前物品（背包/装备/手持）
- 破坏方块
- 前往指定坐标
- 合成物品
- 获取周围方块与实体

所有工具均通过 ``mc_adapter`` 插件暴露的 ``MCBridgeService`` 调用 bridge RPC，
因此**强依赖** ``mc_adapter`` 插件（适配器 + 服务）已加载并就绪。
所有工具的 ``associated_platforms`` 限定为 ``["minecraft"]``，
确保 LLM 只在 MC 平台聊天流中调用，不会在其他平台误触发。
"""

__version__ = "1.0.0"
__author__ = "MoFox Team"
