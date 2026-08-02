import asyncio, json, uuid, websockets

URL = "ws://127.0.0.1:8097/mc"

async def main():
    async with websockets.connect(URL) as ws:
        rid = uuid.uuid4().hex
        await ws.send(json.dumps({"type": "rpc", "id": rid, "method": "get_surroundings", "args": {"radius": 64, "block_filter": "log"}}))
        # 连续读几条，看原始格式
        for i in range(3):
            try:
                resp = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
                print(f"[{i}] {json.dumps(resp, ensure_ascii=False)[:500]}")
            except asyncio.TimeoutError:
                print(f"[{i}] timeout")
                break

asyncio.run(main())
