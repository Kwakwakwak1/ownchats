"""Coolify task inside socialmedia-api. Only public profile metadata leaves Social."""
import asyncio
import hashlib
import hmac
import json
import os
import time

import asyncpg
import httpx


async def sync():
    db = await asyncpg.connect(os.environ["DATABASE_URL"], timeout=10)
    try:
        async with db.transaction(readonly=True):
            rows = await db.fetch("""
                SELECT platform, external_id AS id, handle, status
                FROM accounts WHERE platform IN ('facebook', 'instagram', 'tiktok')
                ORDER BY platform, handle
            """)
    finally:
        await db.close()
    body = json.dumps({"at": int(time.time()), "accounts": [dict(r) for r in rows]}, separators=(",", ":")).encode()
    signature = hmac.new(os.environ["META_APP_SECRET"].encode(), b"ownchats-social-v1:" + body, hashlib.sha256).hexdigest()
    async with httpx.AsyncClient(timeout=20) as client:
        response = await client.post("https://chat.kwakwakwak.com/social/sync", content=body,
                                      headers={"X-Social-Signature": signature, "Content-Type": "application/json"})
        response.raise_for_status()
        print("Social accounts synced:", len(rows))


asyncio.run(sync())
