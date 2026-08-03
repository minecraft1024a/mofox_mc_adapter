"""MC 工具共享的 bridge RPC 调用辅助。"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from src.app.plugin_system.api import service_api

if TYPE_CHECKING:
    from mc_adapter.bridge_service import MCBridgeService

_BRIDGE_SERVICE_SIGNATURE = "mc_adapter:service:mc_bridge"


async def call_bridge_rpc(
    method: str,
    args: dict[str, Any],
    failure_prefix: str,
) -> tuple[bool, str | dict[str, Any]]:
    """调用 bridge RPC 并转换为 BaseTool 统一返回值。"""
    service = service_api.get_service(_BRIDGE_SERVICE_SIGNATURE)
    if service is None:
        return False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载"
    bridge_service: "MCBridgeService" = service  # type: ignore[assignment]
    result = await bridge_service.call_rpc(method, args)
    if result.get("status", "error") != "ok":
        return False, result.get("message", "") or f"{failure_prefix}: {result}"
    data = result.get("data")
    return True, data if isinstance(data, dict) else {"raw": data}