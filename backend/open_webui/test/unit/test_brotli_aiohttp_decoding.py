"""aiohttp decodes `Content-Encoding: br` with the Brotli package.

aiohttp 3.14 calls ``Decompressor.process(data, max_length)``; Brotli < 1.2 only takes one
argument, so every brotli-compressed page or upstream response failed with a payload error.
"""

import asyncio

import brotli
from aiohttp import ClientSession, web


def test_aiohttp_reads_brotli_encoded_body():
    body = ("halo brotli " * 4000).encode()

    async def handler(_request):
        return web.Response(
            body=brotli.compress(body), headers={"Content-Encoding": "br"}
        )

    async def fetch() -> bytes:
        app = web.Application()
        app.router.add_get("/", handler)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        try:
            async with ClientSession() as session:
                async with session.get(f"http://127.0.0.1:{port}/") as resp:
                    return await resp.read()
        finally:
            await runner.cleanup()

    assert asyncio.run(fetch()) == body
