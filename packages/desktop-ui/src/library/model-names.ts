// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** "Claude Sonnet (Anthropic API)" reads as "Claude Sonnet". */
export function plainName(name: string): string {
  const base = name.split("(", 1)[0]!.trim();
  return base === "" ? name : base;
}

/** What an owner calls the service, where the library names the program or protocol it uses. */
export function providerName(name: string): string {
  const base = plainName(name);
  if (/^codex/i.test(base)) return "ChatGPT";
  if (/^local$/i.test(base)) return "Private model";
  if (/^http$/i.test(base)) return "Your own server";
  return base;
}
