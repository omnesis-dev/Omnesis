// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isAbort, pathPart } from "../../library/api.js";
import type { Agent } from "../../library/approvals.js";
import type { App } from "../../app/app.js";
import type { Library } from "../../library/library.js";
import type { Icon } from "../../protocol/shapes.js";

export const agentKinds = [
  "claudeCode",
  "codex",
  "chatgpt",
  "claude",
  "grok",
  "muse",
  "antigravity",
  "openclaw",
  "hermes",
  "other",
] as const;
export type AgentKind = (typeof agentKinds)[number];

const ANTHROPIC = "/portal/img/agents/claude.svg";
const OPENAI = `/model-logos/${pathPart("openai")}.svg`;

/** Where the library keeps each logo. One drawn in a single colour follows the text around it. */
const logos: { readonly [K in Exclude<AgentKind, "other">]: string } = {
  claudeCode: ANTHROPIC,
  claude: ANTHROPIC,
  codex: OPENAI,
  chatgpt: OPENAI,
  grok: "/model-logos/xai.svg",
  muse: "/model-logos/meta.svg",
  // The drawing beside it uses masks and filters, which Windows does not draw.
  antigravity: "/portal/img/agents/antigravity.png",
  openclaw: "/portal/img/agents/openclaw.svg",
  hermes: "/portal/img/agents/hermes.png",
};

const names = new Map<string, AgentKind>([
  ["chatgpt", "chatgpt"],
  ["claude", "claude"],
  ["claude apps", "claude"],
  ["claude desktop", "claude"],
  ["claude code", "claudeCode"],
  ["claude cli", "claudeCode"],
  ["codex", "codex"],
  ["codex cli", "codex"],
  ["codex cli rs", "codex"],
  ["grok", "grok"],
  ["grok bot", "grok"],
  ["grokbot", "grok"],
  ["muse", "muse"],
  ["hermes agent", "hermes"],
]);
const families: readonly (readonly [RegExp, AgentKind])[] = [
  [/^(?:openai|chatgpt|codex)\b/, "chatgpt"],
  [/^(?:anthropic|claude)\b/, "claude"],
  [/^(?:google )?antigravity\b/, "antigravity"],
  [/^openclaw\b/, "openclaw"],
  [/^hermes\b/, "hermes"],
];

/** The assistant behind the name an application reports, never behind a name the owner chose. */
export function agentKind(reported: string | null | undefined): AgentKind {
  const name = (reported ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, " ");
  // A numbered installation is still the same application.
  const known = names.get(name.replace(/ \d+$/, ""));
  return known ?? families.find(([pattern]) => pattern.test(name))?.[1] ?? "other";
}

const MAX_LOGO_BYTES = 256 * 1024;
const asked = new WeakMap<Library, Set<string>>();

export function kindIcon(app: App, kind: AgentKind): Icon {
  if (kind === "other") return { symbol: "assistants" };
  const path = logos[kind];
  const template = path.startsWith("/model-logos/");
  const drawn = app.runtime.hasAsset(path);
  if (!drawn) load(app, path);
  return {
    symbol: "assistants",
    ...(drawn ? { asset: path } : {}),
    ...(template ? { template } : {}),
  };
}

/** The kinds to show as examples of what can be connected, each logo once. */
export const suggestedAgents = [
  "claude",
  "chatgpt",
  "grok",
  "muse",
  "antigravity",
  "openclaw",
  "hermes",
] as const satisfies readonly AgentKind[];

export const agentIcon = (app: App, reported: string | null | undefined): Icon =>
  kindIcon(app, agentKind(reported));

export const iconOf = (app: App, agent: Agent | null | undefined): Icon =>
  agentIcon(app, agent?.clientName ?? agent?.integrationSlug);

export const nameOf = (agent: Agent | null | undefined): string =>
  agent?.displayName || "An assistant";

/** Asks each library once for a logo; the symbol stays when it has none. */
function load(app: App, path: string): void {
  const { library } = app;
  const paths = asked.get(library) ?? new Set();
  asked.set(library, paths);
  if (paths.has(path)) return;
  paths.add(path);
  library.api
    .file(path, { maxBytes: MAX_LOGO_BYTES })
    .then(({ mime, data }) => {
      if (!mime.startsWith("image/")) return;
      app.runtime.asset(mime, data, path);
      app.runtime.invalidate();
    })
    .catch((error: unknown) => {
      if (isAbort(error)) paths.delete(path);
    });
}
