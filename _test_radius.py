import asyncio, json, uuid, websockets

URL = "ws://127.0.0.1:8097/mc"

async def rpc(ws, method, args, timeout=15):
    rid = uuid.uuid4().hex
    await ws.send(json.dumps({"type": "rpc", "id": rid, "method": method, "args": args}))
    while True:
        resp = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
        if resp.get("id") == rid:
            return resp

async def main():
    async with websockets.connect(URL) as ws:
        # 1. 大半径扫 log（radius=128，数组过滤）
        r = await rpc(ws, "get_surroundings", {"radius": 128, "block_filter": ["oak_log", "birch_log", "spruce_log", "jungle_log", "acacia_log", "dark_oak_log", "mangrove_log", "cherry_log", "log"]})
        print("=== 大半径找树 ===")
        print("status:", r.get("status"))
        data = r.get("data") or {}
        print("radius 实际:", data.get("radius"))
        blocks = data.get("blocks") or []
        print(f"找到 {len(blocks)} 个原木方块:")
        for b in blocks[:15]:
            print(f"  {b['name']} @ ({b['position']['x']}, {b['position']['y']}, {b['position']['z']}) dist={b['distance']:.1f}")
        if not blocks:
            print("  没有找到原木，看下周围有什么:", [b['name'] for b in (data.get('blocks') or [])[:20]])

        # 2. 半径超限截断测试（传 999）
        r2 = await rpc(ws, "get_surroundings", {"radius": 999, "block_filter": "stone"})
        d2 = r2.get("data") or {}
        print("\n=== 超限截断 ===")
        print("请求 999，实际 radius:", d2.get("radius"), "（应 ≤ 视距×16）")

asyncio.run(main())
