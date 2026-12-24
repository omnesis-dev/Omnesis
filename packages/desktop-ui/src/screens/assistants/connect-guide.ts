// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { AgentKind } from "./agents.js";

export const chatApps: readonly AgentKind[] = ["chatgpt", "claude", "grok", "muse"];
export const developerTools: readonly AgentKind[] = [
  "claudeCode",
  "codex",
  "antigravity",
  "openclaw",
  "hermes",
  "other",
];

export const kindTitle: { readonly [K in AgentKind]: string } = {
  claudeCode: "Claude Code",
  codex: "Codex",
  chatgpt: "ChatGPT",
  claude: "Claude apps",
  grok: "Grok bot",
  muse: "Muse",
  antigravity: "Antigravity",
  openclaw: "OpenClaw",
  hermes: "Hermes",
  other: "Another assistant",
};

export const kindDetail: { readonly [K in AgentKind]: string } = {
  claudeCode: "In your terminal or editor",
  codex: "OpenAI’s coding assistant",
  chatgpt: "On the web, computer or phone",
  claude: "Claude.ai and the Claude apps",
  grok: "xAI’s assistant",
  muse: "Meta’s assistant",
  antigravity: "Google’s coding assistant",
  openclaw: "Your own OpenClaw agent",
  hermes: "Your own Hermes agent",
  other: "Any assistant that supports MCP",
};

/** An assistant that joins as a device of its own, with a code inside its command. */
export const pairs = (kind: AgentKind): kind is "openclaw" | "hermes" =>
  kind === "openclaw" || kind === "hermes";

export interface GuideCommand {
  readonly id: string;
  readonly label: string;
  readonly text: string;
}

export interface GuideLink {
  readonly name: string;
  readonly title: string;
  readonly url: string;
}

export interface Guide {
  readonly steps: readonly string[];
  /** What to copy: commands for a terminal or a message for the assistant. */
  readonly commands: readonly GuideCommand[];
  /** The bare address is typed into the assistant's own settings. */
  readonly needsAddress: boolean;
  readonly links: readonly GuideLink[];
}

const quoted = (value: string): string =>
  /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

export interface GuideAddress {
  readonly mcp: string;
  /** The library's address on its own. */
  readonly library: string;
  /** The code that an assistant with its own device joins with. */
  readonly code?: string;
}

/** The exact steps that add Omnesis to one kind of assistant. */
export function guideFor(kind: AgentKind, { mcp, library, code }: GuideAddress): Guide {
  const url = quoted(mcp);
  const guide = (
    steps: readonly string[],
    commands: readonly GuideCommand[],
    rest: Partial<Guide> = {},
  ): Guide => ({ steps, commands, needsAddress: false, links: [], ...rest });
  switch (kind) {
    case "claudeCode":
      return guide(
        [
          "Run one of these commands in your terminal. The plugin adds the same server plus skills that teach Claude to use Omnesis.",
          "In Claude Code, type /mcp, choose omnesis, then Authenticate.",
        ],
        [
          {
            id: "plugin",
            label: "Install the plugin (recommended)",
            text: `claude plugin marketplace add omnesis-dev/Omnesis --sparse .claude-plugin plugins/omnesis-claude && claude plugin install omnesis@omnesis --config omnesis_mcp_url=${url}`,
          },
          {
            id: "server",
            label: "Only add the server",
            text: `claude mcp add --transport http --scope user omnesis ${url}`,
          },
        ],
      );
    case "codex":
      return guide(
        [
          "Codex 0.147 or later is needed. Run codex update if yours is older.",
          "Run these commands in your terminal. Codex opens the sign-in as soon as the server is added.",
          "Start a new thread in Codex afterwards.",
        ],
        [
          {
            id: "server",
            label: "Add the server",
            text: `codex mcp add omnesis --url ${url} --oauth-resource ${url}`,
          },
          {
            id: "plugin",
            label: "Recommended: add the skills that teach Codex to use Omnesis",
            text: "codex plugin marketplace add omnesis-dev/Omnesis --sparse .agents/plugins --sparse plugins/omnesis && codex plugin add omnesis@omnesis",
          },
        ],
      );
    case "chatgpt":
      return guide(
        [
          "Open ChatGPT plugins, select +, then Add custom MCP server.",
          "Name it Omnesis, paste this address into Server URL and choose OAuth.",
          "Select I understand and want to continue, then Create as a plugin, and finish the sign-in that opens.",
        ],
        [],
        {
          needsAddress: true,
          links: [
            {
              name: "assistant-plugins-link",
              title: "Open ChatGPT Plugins",
              url: "https://chatgpt.com/plugins",
            },
            {
              name: "assistant-requirements-link",
              title: "No “Add custom MCP server”? See ChatGPT’s requirements",
              url: "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt",
            },
          ],
        },
      );
    case "claude":
      return guide(
        [
          "On claude.ai or in the Claude desktop app, open Customize, then Connectors.",
          "Add a custom connector named Omnesis with your library’s address.",
          "Choose Connect and finish the sign-in that opens.",
        ],
        [],
        { needsAddress: true },
      );
    case "grok":
    case "muse":
      return guide(
        [`Copy this message and send it to ${kindTitle[kind]}.`, "Finish the sign-in it opens."],
        [
          {
            id: "message",
            label: `Paste this into ${kindTitle[kind]}`,
            text:
              kind === "grok"
                ? `Please connect to Omnesis using my MCP server at ${mcp} and authenticate with OAuth.`
                : `Please install this MCP server in Muse: ${mcp} (Omnesis). Authenticate with OAuth.`,
          },
        ],
      );
    case "antigravity":
      return guide(
        [
          "Run this command in your terminal.",
          "In Antigravity, type /mcp, choose omnesis, then Authenticate, and approve in the browser that opens.",
          "Copy the authorization code the Antigravity page shows and paste it into Antigravity.",
        ],
        [{ id: "server", label: "Add the server", text: `agy mcp add omnesis ${url}` }],
      );
    case "openclaw":
    case "hermes": {
      const flags = `--gateway-url ${quoted(library)}${code ? ` --code ${quoted(code)}` : ""}`;
      const title = kindTitle[kind];
      return guide(
        [
          `On the computer that runs ${title}, run one of these commands.`,
          `It installs the Omnesis plugin and restarts ${title} once you agree. The code in the command works once.`,
        ],
        [
          {
            id: "install",
            label: "If Omnesis is not installed there",
            text: `curl -fsSL https://omnesis.dev/install.sh | sh -s -- --${kind} ${flags}`,
          },
          {
            id: "connect",
            label: "If the Omnesis command line is installed there",
            text: `omnesis connect ${kind} ${flags}`,
          },
        ],
      );
    }
    case "other":
      return guide(
        [
          "In your assistant’s settings, add a remote MCP server named Omnesis.",
          "Paste your library’s address and choose OAuth sign-in.",
        ],
        [],
        { needsAddress: true },
      );
  }
}
