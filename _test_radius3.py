import asyncio, json, uuid, websockets

URL = "ws://127.0.0.1:8097/mc"

async def rpc(ws, method, args, timeout=15):
    rid = uuid.uuid4().hex
    await ws.send(json.dumps({"type": "rpc", "id": rid, "method": method, "args": args}))
    while True:
        resp = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
        if resp.get("type") == "rpc_response" and resp.get("id") == rid:
            return resp

async def main():
    async with websockets.connect(URL) as ws:
        # 1. 数组过滤：多种原木
        r = await rpc(ws, "get_surroundings", {"radius": 128, "block_filter": ["oak_log", "birch_log", "spruce_log", "cherry_log"]})
        print("=== 数组过滤找树 ===")
        print("success:", r.get("success"), "| radius 实际:", (r.get("result") or {}).get("radius"))
        blocks = (r.get("result") or {}).get("blocks") or []
        print(f"找到 {len(blocks)} 个原木:")
        for b in blocks[:10]:
            print(f"  {b['name']} @ ({b['position']['x']}, {b['position']['y']}, {b['position']['z']})")

        # 2. 超限截断
        r2 = await rpc(ws, "get_surroundings", {"radius": 999, "block_filter": "stone"})
        print("\n=== 超限截断 ===")
        print("请求 999 → 实际 radius:", (r2.get("result") or {}).get("radius"), "（应为视距 8×16=128）")

asyncio.run(main())
