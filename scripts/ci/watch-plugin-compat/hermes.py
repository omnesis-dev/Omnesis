# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

"""Feed gateway commands to the checkout's real adapter and inert Hermes host."""

import asyncio
import importlib.util
import json
import sys


async def main():
    spec = importlib.util.spec_from_file_location("hermes_host", sys.argv[1])
    host = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = host
    spec.loader.exec_module(host)
    test = host.AdapterLifecycleTests()
    await test.asyncSetUp()
    try:
        posts = test._capture_posts()
        for line in sys.stdin:
            command = json.loads(line)
            reply = await host.dispatch_frame(
                test.instance, command["id"], command["type"], command["payload"]
            )
            if command["type"] == "subscription.commit" and reply["ok"]:
                if not reply["result"]["duplicate"]:
                    await test.instance.send("omnesis-wf_fictional", "Filed the bulletin.")
                    await test._end_run()
            print(json.dumps({
                "reply": reply,
                "messages": [event.text for event in test.instance.events],
                "posts": posts,
            }), flush=True)
    finally:
        await test.asyncTearDown()


asyncio.run(main())
