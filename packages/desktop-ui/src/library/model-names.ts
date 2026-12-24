// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const PRIVATE = "Private model";
const OWN = "Your own server";

/** "Claude Sonnet (Anthropic API)" reads as "Claude Sonnet". */
export function plainName(name: string): string {
  const base = name.split("(", 1)[0]!.trim();
  return base === "" ? name : base;
}

/** What an owner calls the service, where the library names the program or protocol it uses. */
export function providerName(name: string): string {
  const base = plainName(name);
  if (/^codex/i.test(base)) return "ChatGPT";
  if (/^local$/i.test(base)) return PRIVATE;
  if (/^http$/i.test(base)) return OWN;
  return base;
}

/** What to say about a model that was chosen and does not answer. */
export function notResponding(model: { modelName: string; providerLabel: string }): string {
  const provider = providerName(model.providerLabel);
  const name = plainName(model.modelName);
  if (name === "") return `${provider} isn’t responding.`;
  const maker = provider === PRIVATE || provider === OWN ? "" : ` from ${provider}`;
  return `${name}${maker} isn’t responding.`;
}
