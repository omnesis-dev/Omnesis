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

export interface GuideStep {
  readonly text: string;
  /** What to copy: commands for a terminal or a message for the assistant. */
  readonly commands?: readonly GuideCommand[];
  /** The bare address is typed into the assistant's own settings. */
  readonly needsAddress?: boolean;
  readonly link?: GuideLink;
}

export interface Guide {
  readonly steps: readonly GuideStep[];
  /** Where to look when the steps do not match what the assistant shows. */
  readonly help?: GuideLink;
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
  switch (kind) {
    case "claudeCode":
      return {
        steps: [
          {
            text: "Run one of these commands in your terminal. The plugin adds the same server plus skills that teach Claude to use Omnesis.",
            commands: [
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
          },
          { text: "In Claude Code, type /mcp, choose omnesis, then Authenticate." },
        ],
      };
    case "codex":
      return {
        steps: [
          { text: "Codex 0.147 or later is needed. Run codex update if yours is older." },
          {
            text: "Run these commands in your terminal. Codex opens the sign-in as soon as the server is added.",
            commands: [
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
          },
          { text: "Start a new thread in Codex afterwards." },
        ],
      };
    case "chatgpt":
      return {
        steps: [
          {
            text: "Open ChatGPT plugins, select +, then Add custom MCP server.",
            link: {
              name: "assistant-plugins-link",
              title: "Open ChatGPT Plugins",
              url: "https://chatgpt.com/plugins",
            },
          },
          {
            text: "Name it Omnesis, paste this address into Server URL and choose OAuth.",
            needsAddress: true,
          },
          {
            text: "Select I understand and want to continue, then Create as a plugin, and finish the sign-in that opens.",
          },
        ],
        help: {
          name: "assistant-requirements-link",
          title: "No “Add custom MCP server”? See ChatGPT’s requirements",
          url: "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt",
        },
      };
    case "claude":
      return {
        steps: [
          { text: "On claude.ai or in the Claude desktop app, open Customize, then Connectors." },
          {
            text: "Add a custom connector named Omnesis with your library’s address.",
            needsAddress: true,
          },
          { text: "Choose Connect and finish the sign-in that opens." },
        ],
      };
    case "grok":
    case "muse":
      return {
        steps: [
          {
            text: `Copy this message and send it to ${kindTitle[kind]}.`,
            commands: [
              {
                id: "message",
                label: `Paste this into ${kindTitle[kind]}`,
                text:
                  kind === "grok"
                    ? `Please connect to Omnesis using my MCP server at ${mcp} and authenticate with OAuth.`
                    : `Please install this MCP server in Muse: ${mcp} (Omnesis). Authenticate with OAuth.`,
              },
            ],
          },
          { text: "Finish the sign-in it opens." },
        ],
      };
    case "antigravity":
      return {
        steps: [
          {
            text: "Run this command in your terminal.",
            commands: [
              { id: "server", label: "Add the server", text: `agy mcp add omnesis ${url}` },
            ],
          },
          {
            text: "In Antigravity, type /mcp, choose omnesis, then Authenticate, and approve in the browser that opens.",
          },
          {
            text: "Copy the authorization code the Antigravity page shows and paste it into Antigravity.",
          },
        ],
      };
    case "openclaw":
    case "hermes": {
      const flags = `--gateway-url ${quoted(library)}${code ? ` --code ${quoted(code)}` : ""}`;
      const title = kindTitle[kind];
      return {
        steps: [
          {
            text: `On the computer that runs ${title}, run one of these commands.`,
            commands: [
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
          },
          {
            text: `It installs the Omnesis plugin and restarts ${title} once you agree. The code in the command works once.`,
          },
        ],
      };
    }
    case "other":
      return {
        steps: [
          { text: "In your assistant’s settings, add a remote MCP server named Omnesis." },
          {
            text: "Paste your library’s address and choose OAuth sign-in.",
            needsAddress: true,
          },
        ],
      };
  }
}
