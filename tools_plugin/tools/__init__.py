"""MC Tools 工具集合。

每个 ``.py`` 文件定义一个 ``BaseTool`` 子类，对应一个或多个 bridge RPC method。
工具类在 ``plugin.py`` 中按 ``tools`` 配置开关条件注册到 LLM tool 调度器。

设计：
- 工具层只做"编排"——把 LLM 的自然语言意图转译为 bridge RPC 调用，
  再把 bridge 返回的结构化结果格式化回 LLM 可读的文本/字典。
- 工具的状态全部由 bridge 端持有（如跟随目标、活跃标志、寻路目标），
  Python 端不缓存任何运行时状态，避免与 bridge 失同步。
- 所有工具的 ``associated_platforms`` 设为 ``["minecraft"]``，
  chatter 仅在 MC 平台聊天流中可用——其他平台（QQ/群等）不会注册。
- bridge 端 RPC 总是注册，工具开关仅控制是否以 BaseTool 形式
  暴露给 LLM——关闭工具后，仍可通过 ``MCBridgeService`` 直接代码调用。
"""

from __future__ import annotations

from .activate_block import ActivateBlockTool
from .advanced_entity_action import AdvancedEntityActionTool
from .attack_entity import AttackEntityTool
from .break_block import BreakBlockTool
from .collect_item import CollectItemTool
from .container_action import ContainerActionTool
from .communication_action import CommunicationActionTool
from .craft_item import CraftItemTool
from .do_task import DoTaskTool
from .drop_item import DropItemTool
from .equip_item import EquipItemTool
from .explore_area import ExploreAreaTool
from .follow_player import FollowPlayerTool
from .get_status import GetStatusTool
from .get_surroundings import GetSurroundingsTool
from .goto_nearest import GotoNearestTool
from .goto_position import GotoPositionTool
from .get_recent_chat import GetRecentChatTool
from .interact_entity import InteractEntityTool
from .item_transfer import ItemTransferTool
from .look_at import LookAtTool
from .mc_session import MCSessionTool
from .observation_action import ObservationActionTool
from .place_block import PlaceBlockTool
from .player_action import PlayerActionTool
from .run_command import RunCommandTool
from .set_controls import SetControlsTool
from .sleep_action import SleepActionTool
from .swing_arm import SwingArmTool
from .survival_action import SurvivalActionTool
from .use_item import UseItemTool
from .view_inventory import ViewInventoryTool
from .workstation_action import WorkstationActionTool

__all__ = [
    "FollowPlayerTool",
    "GetStatusTool",
    "ViewInventoryTool",
    "GetSurroundingsTool",
    "BreakBlockTool",
    "CollectItemTool",
    "GotoNearestTool",
    "GotoPositionTool",
    "CraftItemTool",
    "DoTaskTool",
    "DropItemTool",
    "EquipItemTool",
    "ExploreAreaTool",
    "AttackEntityTool",
    "InteractEntityTool",
    "AdvancedEntityActionTool",
    "ActivateBlockTool",
    "UseItemTool",
    "PlaceBlockTool",
    "EquipItemTool",
    "DropItemTool",
    "SetControlsTool",
    "LookAtTool",
    "RunCommandTool",
    "ContainerActionTool",
    "ItemTransferTool",
    "WorkstationActionTool",
    "SleepActionTool",
    "SurvivalActionTool",
    "PlayerActionTool",
    "ObservationActionTool",
    "CommunicationActionTool",
    "SwingArmTool",
    "GetRecentChatTool",
    "MCSessionTool",
]
