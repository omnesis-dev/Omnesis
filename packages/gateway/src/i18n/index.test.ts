// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { renderOauthCallbackPage } from "../http/oauth-callback.js";
import { renderConsentGonePage } from "../http/routes/oauth-consent-page.js";
import { renderStartupPage } from "../startup/page.js";
import { PairingNotifier } from "../push/pairing-notifier.js";
import { it } from "./it.js";
import { en } from "./en.js";
import { gt, resolveGatewayLocale, resolveRequestLocale } from "./index.js";

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

function placeholders(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER_RE)].map((m) => m[1]!).sort();
}

describe("gateway i18n catalogs", () => {
  test("it matches en keys, non-empty values, and placeholders", () => {
    const enKeys = Object.keys(en).sort();
    const itKeys = Object.keys(it).sort();
    expect(itKeys).toEqual(enKeys);

    for (const key of enKeys) {
      const enVal = en[key as keyof typeof en];
      const itVal = it[key as keyof typeof it];
      expect(enVal.trim().length, `en.${key}`).toBeGreaterThan(0);
      expect(itVal.trim().length, `it.${key}`).toBeGreaterThan(0);
      expect(placeholders(itVal), `placeholders for ${key}`).toEqual(placeholders(enVal));
    }
  });

  test("gt interpolates placeholders in the requested locale", () => {
    expect(gt("en", "oauth.consent.title", { clientName: "MyApp" })).toBe("Authorize MyApp");
    expect(gt("it", "oauth.consent.title", { clientName: "MyApp" })).toBe("Autorizza MyApp");
  });

  test("resolveGatewayLocale defaults auto/undefined to en", () => {
    expect(resolveGatewayLocale(undefined)).toBe("en");
    expect(resolveGatewayLocale("auto")).toBe("en");
    expect(resolveGatewayLocale("it")).toBe("it");
  });

  test("resolveRequestLocale negotiates Accept-Language with gateway fallback", () => {
    expect(resolveRequestLocale("it-CH,it;q=0.9,en;q=0.8")).toBe("it");
    expect(resolveRequestLocale("fr-FR,fr;q=0.9", "it")).toBe("it");
    expect(resolveRequestLocale(undefined, "it")).toBe("it");
    expect(resolveRequestLocale(undefined, "auto")).toBe("en");
  });

  test("gateway HTML renderers and push notifiers localize in Italian", async () => {
    const cbHtml = renderOauthCallbackPage("success", "OK", undefined, "it");
    expect(cbHtml).toContain('<html lang="it">');
    expect(cbHtml).toContain("Autorizzazione ricevuta");

    const goneHtml = renderConsentGonePage({ nonce: "n", locale: "it" });
    expect(goneHtml).toContain('<html lang="it">');
    expect(goneHtml).toContain("Questa richiesta non è più disponibile");

    const startupHtml = renderStartupPage("it");
    expect(startupHtml).toContain('<html lang="it">');
    expect(startupHtml).toContain("Il gateway si sta avviando");

    const published: Array<{ title: string; body: string }> = [];
    const notifier = new PairingNotifier(
      {
        publish: async (message) => {
          published.push({ title: message.title, body: message.body });
          return [];
        },
      },
      () => [
        {
          id: "dev_admin" as never,
          name: "Phone",
          kind: "ios",
          revokedAt: null,
          capabilities: { pairingNotifications: true },
        } as never,
      ],
      () => ["dev_admin" as never],
      () => "it",
    );
    await notifier.notify({
      requestId: "req_1",
      expiresAt: Date.now() + 60_000,
      kind: "collector",
    });
    expect(published[0]).toEqual({
      title: "Sei tu?",
      body: "Un collector vuole connettersi al gateway. Tocca per esaminare.",
    });
  });
});
