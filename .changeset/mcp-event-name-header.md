---
"omnesis": patch
---

A script that polls or streams watch firings with MCP protocol version 2026-07-28 must now send the `Mcp-Name` header (`omnesis.watch.fired`) with every `events/poll` and `events/stream` request; one without it is refused with HTTP 400. Add the header to any helper script you wrote. Clients on earlier protocol versions, webhooks and the Claude Code plugin are unaffected.
