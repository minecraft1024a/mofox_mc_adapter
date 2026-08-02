"""直接连接 mc bridge WebSocket 的测试脚本（不经过 Neo-MoFox）。

用法: python _test_bridge_ws.py
"""
import asyncio
import json
import sys
import uuid

try:
    import websockets
except ImportError:
    print("缺少 websockets 库，尝试 aiohttp")
    sys.exit(2)

URL = "ws://127.0.0.1:8097/mc"


async def main() -> None:
    print(f"连接 {URL} ...")
    async with websockets.connect(URL) as ws:
        print("已连接！")

        # 测试 ping
        rpc_id = uuid.uuid4().hex
        await ws.send(json.dumps({"type": "rpc", "id": rpc_id, "method": "ping", "args": {}}))
        resp = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
        print("ping 响应:", json.dumps(resp, ensure_ascii=False))

        # 测试 get_status
        rpc_id = uuid.uuid4().hex
        await ws.send(json.dumps({"type": "rpc", "id": rpc_id, "method": "get_status", "args": {}}))
        resp = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
        print("get_status 响应:", json.dumps(resp, ensure_ascii=False))

    print("链路测试完成")


if __name__ == "__main__":
    asyncio.run(main())
