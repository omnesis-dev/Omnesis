# Omnesis plugin for Claude Code

Connects Claude Code to your own Omnesis gateway and teaches Claude how to use it.

- **One MCP server.** The plugin declares an HTTP MCP server named `omnesis`. When you enable the plugin, Claude Code asks for its **MCP URL**: the HTTPS address ending in `/mcp` shown under **Settings → Access → Connect an agent** in your Omnesis portal. Claude Code then signs in with OAuth; the plugin stores no gateway credential.
- **Watch firings.** A hooks module wakes the session when one of its Omnesis watches fires. See [Watch firings](#watch-firings).
- **Three skills.** `omnesis` covers privacy-reviewed Answer and Notes capture, `omnesis-direct` covers the raw read-only Direct tools, and `connect-omnesis` walks through setup and repair. Which tools appear depends on the access level you approve for the connection in Omnesis.

## Install

```text
claude plugin marketplace add omnesis-dev/Omnesis --sparse .claude-plugin plugins/omnesis-claude
claude plugin install omnesis@omnesis --config omnesis_mcp_url=https://gateway.example.org/mcp
```

`--sparse` checks out only the plugin rather than the whole Omnesis repository. Inside Claude Code, `/plugin marketplace add omnesis-dev/Omnesis` and `/plugin install omnesis@omnesis` do the same with a full checkout.

Use your gateway's MCP URL in place of the example. Installing from inside Claude Code asks for it instead, and `/plugin configure omnesis@omnesis` changes it later. Then run `/mcp`, select **omnesis**, choose **Authenticate**, and approve the connection in Omnesis.

Install the plugin or add the server by hand with `claude mcp add`, not both: the plugin declares the same connection.

## Watch firings

When the connection's access level lets Claude Code keep watches (an Omnesis Lab feature), a watch Claude creates with `create_watch` reaches the session that created it.

- **Tickets.** After its own `omnesis` server's `create_watch` returns a watch, the plugin calls that server's `get_watch_ticket` tool itself, over the session's connection, for the watch's delivery ticket. Omnesis offers that tool only to Claude Code and issues a ticket only to the connection that keeps the watch; the plugin hides the tool from the model, so the ticket never enters the conversation. A watch's firings therefore come back to the session that created it. A ticket opens the MCP `events/stream` push stream for that one watch and nothing else. The plugin keeps the session's tickets and its position in each stream in its plugin store, keyed by the session id, and forgets a session nobody used for 30 days.
- **Helper.** `helper/omnesis-events.mjs` holds the streams open at the configured MCP URL. It has no dependencies and runs with Node or Bun, whichever is on the `PATH`. It reconnects after a drop, or after three heartbeats of silence, with a growing backoff, and resumes from the last position it read.
- **Prompts.** When the session is idle, the plugin submits a prompt such as `Watch new mail fired (firing …); ask Omnesis about it with ask_omnesis firingId=…`. Several firings go in one prompt. A firing already put to the session is dropped if a stream brings it again.
- **Same session.** A firing always comes back to the session that created the watch. A watch whose `prefer` is `fresh_run` is still delivered there; the plugin does not start a new session. The answer to `ask_omnesis` about the firing carries the watch's approved instructions.
- **Closed sessions.** Resuming a session, after a restart too, reopens its streams where they stopped and puts every firing it missed in one prompt. A firing whose stream stays closed for 10 minutes is brought to the Omnesis owner as a notification instead; resuming still delivers it.

A connection hook the owner set in Omnesis takes a watch's firings ahead of the plugin's stream; the plugin still tells the session about them.

The helper sends a ticket only to the configured MCP URL, which must be HTTPS (plain HTTP only to `localhost`). A ticket ends when Claude deletes its watch, when the owner deletes it in Omnesis or its record expires, when its connection is removed, or when Watches is turned off; the gateway then refuses the ticket or answers that the watch is gone, and the plugin stops that stream for good. While the connection's access is held, the gateway refuses the stream and the helper tries again every five minutes. See [Omnesis Watch](https://omnesis.dev/docs/experimental#watch-claude-code) for the gateway's side.

Develop the hooks module with `claude plugin validate plugins/omnesis-claude` and `node scripts/release/test-claude-plugin.mjs`, which runs the engine-level tests with `claude plugin test` on a copy of the plugin. The pure logic and the helper are tested with Vitest under `scripts/release/omnesis-claude/`. Tests stay outside the plugin so they never ship with it.

## Updates

Claude Code does not update plugins from third-party marketplaces unless you turn on auto-update for the marketplace under `/plugin` → **Marketplaces**. To update by hand:

```text
claude plugin marketplace update omnesis
claude plugin update omnesis@omnesis
```

The plugin's version follows the Omnesis release. Its skills treat the live tool list as authoritative, so a plugin newer than your gateway never calls a tool the gateway does not offer.

## Where it does not apply

Claude Code in VS Code and in the Claude desktop app cannot prompt for plugin options; set the URL from a terminal as above. The desktop app and VS Code run the same plugin hooks that wake a session on a watch firing, but that has not been checked by hand there. Chats on claude.ai, in the Claude desktop app and in Cowork connect through a custom connector instead. See [Agents & MCP](https://omnesis.dev/docs/connect).
