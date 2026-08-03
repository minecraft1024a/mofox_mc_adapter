"""MC Tools 配置定义。

配置分两个节：
- plugin：插件启用开关与配置版本。
- tools：工具层开关。每个工具对应一个 bridge RPC method，Python 端以
  BaseTool 组件形式暴露给 LLM。``tools.enabled`` 是总开关，关闭后所有
  工具都不会注册到 LLM（即便分项开关开启）；每个工具子节另有独立开关
  ``enabled`` 用于单独控制。bridge 端的 RPC 总是注册，开关仅在 Python
  端控制是否暴露给 LLM。

平台约束：
- 所有工具类 ``associated_platforms = ["minecraft"]``，仅 MC 平台聊天流可用。
- 本插件**强依赖** ``mc_adapter`` 插件已加载并就绪；否则所有工具调用
  会返回 "MC bridge 服务未就绪" 错误。
"""

from __future__ import annotations

from typing import ClassVar

from src.core.components.base.config import (
    BaseConfig,
    Field,
    SectionBase,
    config_section,
)


class MCToolsConfig(BaseConfig):
    """Minecraft 工具插件配置。"""

    name: ClassVar[str] = "config"
    description: ClassVar[str] = "Minecraft 工具插件配置"

    @config_section("plugin", title="插件设置", tag="plugin")
    class PluginSection(SectionBase):
        """插件基本配置。"""

        enabled: bool = Field(
            default=True,
            description="是否启用 MC 工具插件",
            label="启用插件",
            tag="plugin",
        )
        config_version: str = Field(
            default="1.1.0",
            description="配置文件版本",
            label="配置版本",
            disabled=True,
            tag="general",
        )

    @config_section("context", title="区块上下文", tag="context")
    class ContextSection(SectionBase):
        """每次 Minecraft LLM 请求的当前区块快照配置。"""

        enabled: bool = Field(
            default=True,
            description="是否在每次 Minecraft LLM 请求前注入 bot 当前区块摘要",
            label="启用区块上下文",
            tag="context",
        )
        cache_ttl_seconds: float = Field(
            default=5.0,
            description="同一区块方块扫描的缓存秒数；坐标和实体仍每次实时读取",
            label="方块扫描缓存秒数",
            tag="context",
        )
        max_block_types: int = Field(
            default=16,
            description="每次上下文最多列出的主要方块种类数",
            label="主要方块种类上限",
            tag="context",
        )
        max_notable_blocks: int = Field(
            default=16,
            description="每次上下文最多列出的最近资源或设施种类数",
            label="显著方块上限",
            tag="context",
        )
        rpc_timeout_seconds: float = Field(
            default=8.0,
            description="读取区块上下文 RPC 的超时秒数；失败时不阻断 LLM 请求",
            label="读取超时秒数",
            tag="context",
        )
        structure_scan_radius_chunks: int = Field(
            default=4,
            description="原版结构附近扫描半径（区块）；需要配置 bridge 的 minecraft.world_path",
            label="结构扫描半径（区块）",
            tag="context",
        )

    @config_section("tools", title="工具开关", tag="tool")
    class ToolsSection(SectionBase):
        """工具层开关。

        每个工具对应一个 bridge RPC method（bridge 端总是注册），
        Python 端以 BaseTool 组件形式暴露给 LLM。本节控制是否将
        工具注册到 LLM tool 调度器：

        - ``enabled`` 为总开关：关闭后所有工具都不注册（即便分项开关开启）。
        - 各工具子节另有独立开关，用于单独控制。

        bridge 端 RPC 的注册不受本节影响——``MCBridgeService.call_rpc``
        始终可被代码直接调用，本节仅决定是否暴露给 LLM 自动调用。

        所有工具 ``associated_platforms = ["minecraft"]``，
        仅在 MC 平台聊天流中可用。
        """

        enabled: bool = Field(
            default=True,
            description=(
                "工具总开关：关闭后所有 MC 工具都不会注册到 LLM。"
                "bridge 端 RPC 仍可被代码直接调用，仅影响 LLM 自动调用"
            ),
            label="启用工具",
            tag="tool",
        )

        @config_section("follow_player", title="跟随玩家", tag="tool")
        class FollowPlayerSection(SectionBase):
            """跟随玩家工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将跟随玩家工具暴露给 LLM",
                label="启用跟随玩家工具",
                tag="tool",
            )

        @config_section("get_status", title="获取状态", tag="tool")
        class GetStatusSection(SectionBase):
            """获取状态工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将获取状态工具暴露给 LLM",
                label="启用获取状态工具",
                tag="tool",
            )

        @config_section("view_inventory", title="查看背包", tag="tool")
        class ViewInventorySection(SectionBase):
            """查看背包装备工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将查看背包工具暴露给 LLM",
                label="启用查看背包工具",
                tag="tool",
            )

        @config_section("get_surroundings", title="查看周围", tag="tool")
        class GetSurroundingsSection(SectionBase):
            """查看周围方块与实体工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将查看周围工具暴露给 LLM",
                label="启用查看周围工具",
                tag="tool",
            )

        @config_section("break_block", title="破坏方块", tag="tool")
        class BreakBlockSection(SectionBase):
            """破坏方块工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将破坏方块工具暴露给 LLM",
                label="启用破坏方块工具",
                tag="tool",
            )

        @config_section("collect_item", title="收集物品", tag="tool")
        class CollectItemSection(SectionBase):
            """收集物品工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将收集物品工具暴露给 LLM",
                label="启用收集物品工具",
                tag="tool",
            )

        @config_section("goto_position", title="前往坐标", tag="tool")
        class GotoPositionSection(SectionBase):
            """前往坐标工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将前往坐标工具暴露给 LLM",
                label="启用前往坐标工具",
                tag="tool",
            )

        @config_section("goto_nearest", title="前往最近目标", tag="tool")
        class GotoNearestSection(SectionBase):
            """前往最近目标工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将前往最近目标工具暴露给 LLM",
                label="启用前往最近目标工具",
                tag="tool",
            )

        @config_section("craft_item", title="合成物品", tag="tool")
        class CraftItemSection(SectionBase):
            """合成物品工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将合成物品工具暴露给 LLM",
                label="启用合成物品工具",
                tag="tool",
            )

        @config_section("attack_entity", title="攻击实体", tag="tool")
        class AttackEntitySection(SectionBase):
            """攻击实体工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将攻击实体工具暴露给 LLM",
                label="启用攻击实体工具",
                tag="tool",
            )

        @config_section("interact_entity", title="交互实体", tag="tool")
        class InteractEntitySection(SectionBase):
            """交互实体工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将交互实体工具暴露给 LLM（右键/骑乘等）",
                label="启用交互实体工具",
                tag="tool",
            )

        @config_section("activate_block", title="激活方块", tag="tool")
        class ActivateBlockSection(SectionBase):
            """激活方块工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将激活方块工具暴露给 LLM（右键方块）",
                label="启用激活方块工具",
                tag="tool",
            )

        @config_section("use_item", title="使用物品", tag="tool")
        class UseItemSection(SectionBase):
            """使用物品工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将使用物品工具暴露给 LLM（右键手持物品）",
                label="启用使用物品工具",
                tag="tool",
            )

        @config_section("place_block", title="放置方块", tag="tool")
        class PlaceBlockSection(SectionBase):
            """放置方块工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将放置方块工具暴露给 LLM",
                label="启用放置方块工具",
                tag="tool",
            )

        @config_section("equip_item", title="装备物品", tag="tool")
        class EquipItemSection(SectionBase):
            """装备物品工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将装备物品工具暴露给 LLM（手持/穿戴/快捷栏）",
                label="启用装备物品工具",
                tag="tool",
            )

        @config_section("explore_area", title="探索区域", tag="tool")
        class ExploreAreaSection(SectionBase):
            """探索区域工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将探索区域工具暴露给 LLM",
                label="启用探索区域工具",
                tag="tool",
            )

        @config_section("drop_item", title="丢弃物品", tag="tool")
        class DropItemSection(SectionBase):
            """丢弃物品工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将丢弃物品工具暴露给 LLM",
                label="启用丢弃物品工具",
                tag="tool",
            )

        @config_section("do_task", title="挖掘任务", tag="tool")
        class DoTaskSection(SectionBase):
            """挖掘任务工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将挖掘任务工具暴露给 LLM",
                label="启用挖掘任务工具",
                tag="tool",
            )

        @config_section("set_controls", title="按键控制", tag="tool")
        class SetControlsSection(SectionBase):
            """按键控制工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将按键控制工具暴露给 LLM（移动/跳跃/潜行/冲刺）",
                label="启用按键控制工具",
                tag="tool",
            )

        @config_section("look_at", title="看向", tag="tool")
        class LookAtSection(SectionBase):
            """看向工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将看向工具暴露给 LLM",
                label="启用看向工具",
                tag="tool",
            )

        @config_section("run_command", title="执行命令", tag="tool")
        class RunCommandSection(SectionBase):
            """执行命令工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将执行命令工具暴露给 LLM",
                label="启用执行命令工具",
                tag="tool",
            )

        @config_section("container_action", title="容器操作", tag="tool")
        class ContainerActionSection(SectionBase):
            """容器操作工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将容器操作工具暴露给 LLM（箱子/熔炉/村民交易等）",
                label="启用容器操作工具",
                tag="tool",
            )

        @config_section("sleep_action", title="睡觉", tag="tool")
        class SleepActionSection(SectionBase):
            """睡觉工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将睡觉工具暴露给 LLM",
                label="启用睡觉工具",
                tag="tool",
            )

        @config_section("swing_arm", title="挥动手臂", tag="tool")
        class SwingArmSection(SectionBase):
            """挥动手臂工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将挥动手臂工具暴露给 LLM",
                label="启用挥动手臂工具",
                tag="tool",
            )

        @config_section("item_transfer", title="精确物品转移", tag="tool")
        class ItemTransferSection(SectionBase):
            """精确物品转移工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将精确槽位转移、窗口点击和写书工具暴露给 LLM",
                label="启用精确物品转移工具",
                tag="tool",
            )

        @config_section("survival_action", title="生存操作", tag="tool")
        class SurvivalActionSection(SectionBase):
            """进食、钓鱼和重生工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将进食、钓鱼、重生和生存状态工具暴露给 LLM",
                label="启用生存操作工具",
                tag="tool",
            )

        @config_section("advanced_entity_action", title="实体进阶操作", tag="tool")
        class AdvancedEntityActionSection(SectionBase):
            """实体精确交互和载具工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将实体精确交互、实体放置和载具控制工具暴露给 LLM",
                label="启用实体进阶操作工具",
                tag="tool",
            )

        @config_section("workstation_action", title="工作站操作", tag="tool")
        class WorkstationActionSection(SectionBase):
            """工作站工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将熔炉、附魔、铁砧、交易和通用工作站工具暴露给 LLM",
                label="启用工作站操作工具",
                tag="tool",
            )

        @config_section("player_action", title="玩家动作", tag="tool")
        class PlayerActionSection(SectionBase):
            """玩家原生动作工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将鞘翅、绝对视角、快捷栏和告示牌工具暴露给 LLM",
                label="启用玩家动作工具",
                tag="tool",
            )

        @config_section("observation_action", title="即时观察", tag="tool")
        class ObservationActionSection(SectionBase):
            """即时游戏状态观察工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将状态、准星、玩家、计分板和队伍观察工具暴露给 LLM",
                label="启用即时观察工具",
                tag="tool",
            )

        @config_section("communication_action", title="通信操作", tag="tool")
        class CommunicationActionSection(SectionBase):
            """聊天与资源包响应工具开关。"""

            enabled: bool = Field(
                default=True,
                description="是否将聊天、私聊、补全、等待消息和资源包工具暴露给 LLM",
                label="启用通信操作工具",
                tag="tool",
            )

        follow_player: FollowPlayerSection = Field(default_factory=FollowPlayerSection)
        get_status: GetStatusSection = Field(default_factory=GetStatusSection)
        view_inventory: ViewInventorySection = Field(
            default_factory=ViewInventorySection
        )
        get_surroundings: GetSurroundingsSection = Field(
            default_factory=GetSurroundingsSection
        )
        break_block: BreakBlockSection = Field(default_factory=BreakBlockSection)
        collect_item: CollectItemSection = Field(default_factory=CollectItemSection)
        goto_position: GotoPositionSection = Field(default_factory=GotoPositionSection)
        goto_nearest: GotoNearestSection = Field(default_factory=GotoNearestSection)
        craft_item: CraftItemSection = Field(default_factory=CraftItemSection)
        attack_entity: AttackEntitySection = Field(default_factory=AttackEntitySection)
        interact_entity: InteractEntitySection = Field(
            default_factory=InteractEntitySection
        )
        activate_block: ActivateBlockSection = Field(
            default_factory=ActivateBlockSection
        )
        use_item: UseItemSection = Field(default_factory=UseItemSection)
        place_block: PlaceBlockSection = Field(default_factory=PlaceBlockSection)
        equip_item: EquipItemSection = Field(default_factory=EquipItemSection)
        explore_area: ExploreAreaSection = Field(default_factory=ExploreAreaSection)
        drop_item: DropItemSection = Field(default_factory=DropItemSection)
        do_task: DoTaskSection = Field(default_factory=DoTaskSection)
        set_controls: SetControlsSection = Field(default_factory=SetControlsSection)
        look_at: LookAtSection = Field(default_factory=LookAtSection)
        run_command: RunCommandSection = Field(default_factory=RunCommandSection)
        container_action: ContainerActionSection = Field(
            default_factory=ContainerActionSection
        )
        sleep_action: SleepActionSection = Field(default_factory=SleepActionSection)
        swing_arm: SwingArmSection = Field(default_factory=SwingArmSection)
        item_transfer: ItemTransferSection = Field(default_factory=ItemTransferSection)
        survival_action: SurvivalActionSection = Field(
            default_factory=SurvivalActionSection
        )
        advanced_entity_action: AdvancedEntityActionSection = Field(
            default_factory=AdvancedEntityActionSection
        )
        workstation_action: WorkstationActionSection = Field(
            default_factory=WorkstationActionSection
        )
        player_action: PlayerActionSection = Field(default_factory=PlayerActionSection)
        observation_action: ObservationActionSection = Field(
            default_factory=ObservationActionSection
        )
        communication_action: CommunicationActionSection = Field(
            default_factory=CommunicationActionSection
        )

    plugin: PluginSection = Field(default_factory=PluginSection)
    context: ContextSection = Field(default_factory=ContextSection)
    tools: ToolsSection = Field(default_factory=ToolsSection)
