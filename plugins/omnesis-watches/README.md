# Omnesis Watches plugin for Claude Code (experimental)

Wakes a Claude Code session when an Omnesis watch it created fires. Watches are an Omnesis Lab feature: they work only on a gateway where Omnesis Lab Watches is turned on, for a connection whose access level lets it keep watches. On any other gateway the plugin does nothing.

The plugin depends on the [`omnesis`](../omnesis-claude/README.md) plugin and declares no MCP server of its own. It calls the `omnesis` plugin's server, which holds the session's sign-in, and it asks for the same **MCP URL** so its helper can open the watches' push streams there.

## Install

Install and sign in to the `omnesis` plugin first. Then, with your gateway's MCP URL in place of the example:

```text
claude plugin marketplace add omnesis-dev/Omnesis --sparse .claude-plugin plugins/omnesis-claude plugins/omnesis-watches
claude plugin install omnesis-watches@omnesis --config omnesis_mcp_url=https://gateway.example.org/mcp
```

A marketplace added with `--sparse` holds only the folders it names. If you added it with `plugins/omnesis-claude` alone, remove it with `claude plugin marketplace remove omnesis` and add it again as above, then install both plugins. Inside Claude Code, `/plugin install omnesis-watches@omnesis` installs it from a marketplace added without `--sparse`.

The plugin needs Node or Bun on the `PATH` to run its helper.

## How it works

- **Tickets.** After the `omnesis` server's `create_watch` returns a watch, the plugin calls that server's `get_watch_ticket` tool itself, over the session's connection, for the watch's delivery ticket. Omnesis offers that tool only to Claude Code and issues a ticket only to the connection that keeps the watch; the plugin hides the tool from the model, so the ticket never enters the conversation. A ticket opens the MCP `events/stream` push stream for that one watch and nothing else. The plugin keeps the session's tickets and its position in each stream in its plugin store, keyed by the session id, and forgets a session nobody used for 30 days.
- **Helper.** `helper/omnesis-events.mjs` holds the streams open at the configured MCP URL. It has no dependencies and runs with Node or Bun, whichever is on the `PATH`. It reconnects after a drop, or after three heartbeats of silence, with a growing backoff, and resumes from the last position it read.
- **Prompts.** When the session is idle, the plugin submits a prompt such as `Watch new mail fired (firing …); ask Omnesis about it with ask_omnesis firingId=…`. Several firings go in one prompt. A firing already put to the session is dropped if a stream brings it again.
- **Same session.** A firing always comes back to the session that created the watch. A watch whose `prefer` is `fresh_run` is still delivered there; the plugin does not start a new session. The answer to `ask_omnesis` about the firing carries the watch's approved instructions.
- **Closed sessions.** Resuming a session, after a restart too, reopens its streams where they stopped and puts every firing it missed in one prompt. A firing whose stream stays closed for 10 minutes is brought to the Omnesis owner as a notification instead; resuming still delivers it.

A connection hook the owner set in Omnesis takes a watch's firings ahead of the plugin's stream; the plugin still tells the session about them.

Each ticket is bound to the complete MCP resource URL that issued it, including its path and query. Both plugins must use that same URL. Changing to another gateway or another address of the same gateway holds the stored streams until a fresh ticket is obtained from that resource; tickets without an issuing resource are also held. Upgrade both the gateway and this plugin for bound tickets. Existing queued firing notices and stream positions stay in the session store. Repeating the original `create_watch` request with its original request id lets the plugin obtain a fresh ticket for that watch without creating a duplicate. The helper refuses redirects.

The helper sends a ticket only to the configured MCP URL, which must be HTTPS (plain HTTP only to `localhost`). A ticket ends when Claude deletes its watch, when the owner deletes it in Omnesis or its record expires, when its connection is removed, or when Watches is turned off; the gateway then refuses the ticket or answers that the watch is gone, and the plugin stops that stream for good. While the connection's access is held, the gateway refuses the stream and the helper tries again every five minutes. See [Omnesis Watch](https://omnesis.dev/docs/experimental#watch-claude-code) for the gateway's side.

The desktop app and VS Code run the same plugin hooks, but that has not been checked by hand there.

## Development

Check the hooks module with `claude plugin validate plugins/omnesis-watches` and run `node scripts/release/test-claude-plugin.mjs`, which runs the engine-level tests with `claude plugin test` on a copy of the plugin. The pure logic and the helper are tested with Vitest under `scripts/release/omnesis-watches/`. Tests stay outside the plugin so they never ship with it.
