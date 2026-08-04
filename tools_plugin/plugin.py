"""MC Tools 插件入口。

注册一系列 Minecraft 平台专属工具组件（BaseTool 子类）：

- FollowPlayerTool：让 bot 跟随指定玩家，受 ``tools.follow_player.enabled``
  开关控制；总开关 ``tools.enabled`` 关闭后所有工具都不注册。
- GetStatusTool：查询 bot 当前状态（生命/饥饿/位置/经验等）。
- ViewInventoryTool：查看背包、装备、手持物品。
- GetSurroundingsTool：查看周围方块与实体。
- BreakBlockTool：破坏指定坐标方块。
- GotoPositionTool：寻路到指定坐标。
- GotoNearestTool：寻路到最近的指定方块或实体。
- CollectItemTool：收集附近的指定掉落物。
- ExploreAreaTool：在指定区域自动探索。
- DoTaskTool：挖掘指定方块并拾取掉落物。
- CraftItemTool：合成指定物品。
- AttackEntityTool：攻击指定实体（左键攻击）。
- InteractEntityTool：与实体交互（右键/骑乘/下马）。
- ActivateBlockTool：激活方块（右键方块，开门/开关等）。
- UseItemTool：使用手持物品（右键使用/释放）。
- PlaceBlockTool：放置手持方块。
- EquipItemTool：装备物品（手持/穿戴/快捷栏）。
- DropItemTool：丢弃物品。
- SetControlsTool：按键控制（移动/跳跃/潜行/冲刺）。
- LookAtTool：看向指定位置/实体。
- RunCommandTool：执行服务器命令（/tp、/give 等）。
- ContainerActionTool：操作容器（箱子/熔炉/村民交易等）。
- SleepActionTool：睡觉/醒来。
- SwingArmTool：挥动手臂（动作展示）。

所有工具均通过 ``mc_adapter`` 插件暴露的 ``MCBridgeService`` 调用 bridge
RPC，因此**强依赖** ``mc_adapter`` 插件（适配器 + 服务）已加载并就绪。
本插件不在 ``dependent_components`` 中声明硬依赖（声明后会无法独立卸载
``mc_adapter``），而是在工具执行时通过 ``service_api.get_service`` 软查找
``mc_adapter:service:mc_bridge``，未就绪时返回友好错误。

原 ``MinecraftChunkContextHandler``（区块上下文注入器）已迁移到独立插件
``mc_chatter``，改用 stream 私有 system reminder 机制注入，由
``MCChatter`` 在每轮会话循环顶部刷新。本插件不再注册任何 event_handler。

工具开关的语义：
- bridge 端 RPC 总是注册（``server/src/tools/index.ts`` 无开关）；
- Python 端通过 ``tools`` 配置决定是否以 BaseTool 形式暴露给 LLM。
  关闭工具后 ``MCBridgeService.call_rpc`` 仍可被代码直接调用。
"""

from __future__ import annotations

from typing import cast

from src.app.plugin_system.base import BasePlugin, register_plugin
from src.kernel.logger import get_logger

from .config import MCToolsConfig
from .tools import (
    ActivateBlockTool,
    AdvancedEntityActionTool,
    AttackEntityTool,
    BreakBlockTool,
    CollectItemTool,
    ContainerActionTool,
    CommunicationActionTool,
    CraftItemTool,
    DoTaskTool,
    DropItemTool,
    EquipItemTool,
    ExploreAreaTool,
    FollowPlayerTool,
    GetStatusTool,
    GetSurroundingsTool,
    GotoNearestTool,
    GotoPositionTool,
    GetRecentChatTool,
    InteractEntityTool,
    ItemTransferTool,
    LookAtTool,
    MCSessionTool,
    ObservationActionTool,
    PlaceBlockTool,
    PlayerActionTool,
    RunCommandTool,
    SetControlsTool,
    SleepActionTool,
    SwingArmTool,
    SurvivalActionTool,
    UseItemTool,
    ViewInventoryTool,
    WorkstationActionTool,
)

logger = get_logger("mc_tools")


@register_plugin
class MCToolsPlugin(BasePlugin):
    """Minecraft 工具插件。

    一组 MC 平台专属工具，所有工具 ``associated_platforms = ["minecraft"]``，
    仅在 MC 平台聊天流中可用。强依赖 ``mc_adapter`` 插件已加载（adapter + service），
    但不在 ``dependent_components`` 中声明硬依赖，而是通过 ``service_api`` 软查找。
    """

    plugin_name: str = "mc_tools"
    plugin_description: str = (
        "Minecraft 平台工具集：跟随玩家、获取状态、查看背包、查看周围、"
        "破坏方块、前往坐标、合成物品、攻击实体、交互实体、激活方块、"
        "使用物品、放置方块、装备物品、丢弃物品、按键控制、看向、"
        "执行命令、容器操作、睡觉、挥动手臂、前往最近目标、收集物品、"
        "探索区域、挖掘任务、MC 会话管理（跨平台 join/leave/status）、"
        "最近聊天查询（注入上下文）。"
        "强依赖 mc_adapter 插件已加载。"
    )
    plugin_version: str = "1.2.0"
    plugin_author: str = "MoFox Team"

    configs: list[type] = [MCToolsConfig]
    dependent_components: list[str] = []

    def get_components(self) -> list[type]:
        """返回插件组件类。

        - 各工具受 ``tools.enabled`` 总开关与对应分项开关双重控制：
          - 总开关关闭 → 所有工具都不注册。
          - 分项开关关闭 → 仅对应工具不注册。
        - 关闭后 bridge RPC 仍可被代码直接调用，开关仅决定是否暴露给 LLM。
        """
        components: list[type] = []
        config = cast(MCToolsConfig, self.config) if self.config else None
        if config is None or not config.plugin.enabled:
            return components
        if not config.tools.enabled:
            return components

        if config.tools.follow_player.enabled:
            components.append(FollowPlayerTool)
        if config.tools.get_status.enabled:
            components.append(GetStatusTool)
        if config.tools.view_inventory.enabled:
            components.append(ViewInventoryTool)
        if config.tools.get_surroundings.enabled:
            components.append(GetSurroundingsTool)
        if config.tools.break_block.enabled:
            components.append(BreakBlockTool)
        if config.tools.collect_item.enabled:
            components.append(CollectItemTool)
        if config.tools.goto_position.enabled:
            components.append(GotoPositionTool)
        if config.tools.goto_nearest.enabled:
            components.append(GotoNearestTool)
        if config.tools.craft_item.enabled:
            components.append(CraftItemTool)
        if config.tools.do_task.enabled:
            components.append(DoTaskTool)
        if config.tools.attack_entity.enabled:
            components.append(AttackEntityTool)
        if config.tools.interact_entity.enabled:
            components.append(InteractEntityTool)
        if config.tools.activate_block.enabled:
            components.append(ActivateBlockTool)
        if config.tools.use_item.enabled:
            components.append(UseItemTool)
        if config.tools.place_block.enabled:
            components.append(PlaceBlockTool)
        if config.tools.equip_item.enabled:
            components.append(EquipItemTool)
        if config.tools.explore_area.enabled:
            components.append(ExploreAreaTool)
        if config.tools.drop_item.enabled:
            components.append(DropItemTool)
        if config.tools.set_controls.enabled:
            components.append(SetControlsTool)
        if config.tools.look_at.enabled:
            components.append(LookAtTool)
        if config.tools.run_command.enabled:
            components.append(RunCommandTool)
        if config.tools.container_action.enabled:
            components.append(ContainerActionTool)
        if config.tools.sleep_action.enabled:
            components.append(SleepActionTool)
        if config.tools.swing_arm.enabled:
            components.append(SwingArmTool)
        if config.tools.item_transfer.enabled:
            components.append(ItemTransferTool)
        if config.tools.survival_action.enabled:
            components.append(SurvivalActionTool)
        if config.tools.advanced_entity_action.enabled:
            components.append(AdvancedEntityActionTool)
        if config.tools.workstation_action.enabled:
            components.append(WorkstationActionTool)
        if config.tools.player_action.enabled:
            components.append(PlayerActionTool)
        if config.tools.observation_action.enabled:
            components.append(ObservationActionTool)
        if config.tools.communication_action.enabled:
            components.append(CommunicationActionTool)
        if config.tools.mc_session.enabled:
            components.append(MCSessionTool)
        if config.tools.get_recent_chat.enabled:
            components.append(GetRecentChatTool)
        return components

    async def on_plugin_loaded(self) -> None:
        """插件加载完成。"""
        components_str = ""
        config = cast(MCToolsConfig, self.config) if self.config else None
        if config is not None and config.plugin.enabled and config.tools.enabled:
            enabled_list: list[str] = []
            if config.tools.follow_player.enabled:
                enabled_list.append("follow_player")
            if config.tools.get_status.enabled:
                enabled_list.append("get_status")
            if config.tools.view_inventory.enabled:
                enabled_list.append("view_inventory")
            if config.tools.get_surroundings.enabled:
                enabled_list.append("get_surroundings")
            if config.tools.break_block.enabled:
                enabled_list.append("break_block")
            if config.tools.collect_item.enabled:
                enabled_list.append("collect_item")
            if config.tools.goto_position.enabled:
                enabled_list.append("goto_position")
            if config.tools.goto_nearest.enabled:
                enabled_list.append("goto_nearest")
            if config.tools.craft_item.enabled:
                enabled_list.append("craft_item")
            if config.tools.do_task.enabled:
                enabled_list.append("do_task")
            if config.tools.attack_entity.enabled:
                enabled_list.append("attack_entity")
            if config.tools.interact_entity.enabled:
                enabled_list.append("interact_entity")
            if config.tools.activate_block.enabled:
                enabled_list.append("activate_block")
            if config.tools.use_item.enabled:
                enabled_list.append("use_item")
            if config.tools.place_block.enabled:
                enabled_list.append("place_block")
            if config.tools.equip_item.enabled:
                enabled_list.append("equip_item")
            if config.tools.explore_area.enabled:
                enabled_list.append("explore_area")
            if config.tools.drop_item.enabled:
                enabled_list.append("drop_item")
            if config.tools.set_controls.enabled:
                enabled_list.append("set_controls")
            if config.tools.look_at.enabled:
                enabled_list.append("look_at")
            if config.tools.run_command.enabled:
                enabled_list.append("run_command")
            if config.tools.container_action.enabled:
                enabled_list.append("container_action")
            if config.tools.sleep_action.enabled:
                enabled_list.append("sleep_action")
            if config.tools.swing_arm.enabled:
                enabled_list.append("swing_arm")
            if config.tools.item_transfer.enabled:
                enabled_list.append("item_transfer")
            if config.tools.survival_action.enabled:
                enabled_list.append("survival_action")
            if config.tools.advanced_entity_action.enabled:
                enabled_list.append("advanced_entity_action")
            if config.tools.workstation_action.enabled:
                enabled_list.append("workstation_action")
            if config.tools.player_action.enabled:
                enabled_list.append("player_action")
            if config.tools.observation_action.enabled:
                enabled_list.append("observation_action")
            if config.tools.communication_action.enabled:
                enabled_list.append("communication_action")
            if config.tools.mc_session.enabled:
                enabled_list.append("mc_session")
            if config.tools.get_recent_chat.enabled:
                enabled_list.append("get_recent_chat")
            if enabled_list:
                components_str = ", tools=" + ",".join(enabled_list)
        logger.info(f"mc_tools 插件已加载{components_str}")

    async def on_plugin_unloaded(self) -> None:
        """插件卸载。"""
        logger.info("mc_tools 插件已卸载")
