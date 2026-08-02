import asyncio, json, uuid, websockets

URL = "ws://127.0.0.1:8097/mc"

async def main():
    async with websockets.connect(URL) as ws:
        # get_status 看看返回什么
        rid = uuid.uuid4().hex
        await ws.send(json.dumps({"type": "rpc", "id": rid, "method": "get_status", "args": {}}))
        while True:
            resp = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
            if resp.get("type") == "rpc_response" and resp.get("id") == rid:
                print("get_status:", json.dumps(resp, ensure_ascii=False))
                break

asyncio.run(main())
