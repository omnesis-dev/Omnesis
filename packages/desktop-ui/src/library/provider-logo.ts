// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { pathPart } from "./api.js";
import type { App } from "../app/app.js";
import type { Icon, SymbolName } from "../protocol/shapes.js";

const MAX_LOGO_BYTES = 256 * 1024;
const WITHOUT_LOGO = new Set(["", "local", "replay", "typesafe", "http", "none"]);
/** Sign-ins that carry the logo of the company behind them. */
const MAKERS: Readonly<Record<string, string>> = {
  codex: "openai",
  chatgpt: "openai",
  "claude-code": "anthropic",
};

const identifier = (provider: string): string => `provider-logo:${MAKERS[provider] ?? provider}`;

/** The maker's logo once it is loaded, and a plain symbol until then or when there is none. */
export const providerIcon = (app: App, provider: string, symbol: SymbolName = "sparkle"): Icon => ({
  symbol,
  ...(app.runtime.hasAsset(identifier(provider))
    ? { asset: identifier(provider), template: true }
    : {}),
});

/** Sends the logo to the application. A provider without one keeps the symbol. */
export async function loadProviderLogo(app: App, provider: string): Promise<void> {
  if (WITHOUT_LOGO.has(provider) || app.runtime.hasAsset(identifier(provider))) return;
  try {
    const name = pathPart(MAKERS[provider] ?? provider);
    const { mime, data } = await app.library.api.file(`/model-logos/${name}.svg`, {
      maxBytes: MAX_LOGO_BYTES,
    });
    if (mime === "image/svg+xml") app.runtime.asset(mime, data, identifier(provider));
  } catch {
    // The symbol stands in for it.
  }
}
