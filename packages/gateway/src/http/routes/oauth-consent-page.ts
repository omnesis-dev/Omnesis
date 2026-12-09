// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The server-rendered pages a person sees while a client connects: the
 * consent page with its code and QR while the request is pending, the same
 * page once the request has been decided, and the two terminal pages a
 * browser can land on afterwards.
 */

import { DEFAULT_LOCALE, type SupportedLocale } from "@omnesis/core/i18n";
import { gt } from "../../i18n/index.js";
import type { Context } from "hono";
import type { AuthorizationRequestPublic } from "../../access/types.js";

/** The headers every consent page carries: it renders nothing but itself. */
export function applyConsentHeaders(c: Context, nonce: string): void {
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'self' 'nonce-${nonce}'; font-src 'self'; script-src 'self' 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
  );
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Content-Type-Options", "nosniff");
}

/**
 * The shell shared by every consent page: one stylesheet, one card, so the
 * page a person sees when the request is gone is recognisably the same page
 * they scanned into.
 */
function consentDocument(input: {
  title: string;
  nonce: string;
  main: string;
  script?: string;
  locale: SupportedLocale;
}): string {
  const importMap = `<script type="importmap" nonce="${input.nonce}">{"imports":{"preact":"/portal/vendor/preact.js","preact/hooks":"/portal/vendor/preact-hooks.js","htm/preact":"/portal/vendor/htm-preact.js","qrcode":"/portal/vendor/qrcode.js"}}</script>`;
  return `<!doctype html><html lang="${input.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.title)}</title><link rel="stylesheet" href="/portal/css/style.css">${input.script ? importMap : ""}<style nonce="${input.nonce}">
    :root{color-scheme:light;font-family:Inter,ui-sans-serif,system-ui,sans-serif;color:#15233d;background:#f5f1e9}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#f5f1e9;color:#15233d}.card{width:min(720px,100%);background:#fffdfa;color:#15233d;border:1px solid #d8d2c7;border-radius:24px;padding:30px;box-shadow:0 22px 60px #15233d18}.eyebrow{font:800 12px ui-monospace,monospace;letter-spacing:.12em;text-transform:uppercase;color:#1768cf}h1{color:#15233d;font-size:30px;line-height:1.1;margin:10px 0}p{color:#60708a;line-height:1.55}.facts{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:20px 0}.fact{padding:12px;border-radius:12px;background:#edf3fb;color:#15233d;font-size:13px;overflow-wrap:anywhere}.fact b{display:block;margin-bottom:4px;color:#15233d}.code{display:grid;gap:13px;text-align:center;padding:22px;border-radius:16px;background:#edf3fb;color:#455875}.authorization-qr{display:grid;justify-items:center;gap:8px}.authorization-qr canvas{display:block;width:min(200px,100%);height:auto;border-radius:8px;background:#fff}.user-code-row{display:flex;align-items:center;justify-content:center;gap:10px}.code strong{font:900 32px ui-monospace,monospace;letter-spacing:.12em;color:#15233d}.copy-code{display:grid;width:42px;height:42px;padding:0;place-items:center;border:1px solid #c8d0dc;border-radius:10px;background:#fff;color:#455875;cursor:pointer}.copy-code svg{width:18px;height:18px}.copy-code-done{display:none}.copy-code.is-copied .copy-code-idle{display:none}.copy-code.is-copied .copy-code-done{display:block}.state{display:grid;gap:6px;text-align:center;padding:22px;border-radius:16px;background:#edf3fb;color:#455875}.state strong{font-size:20px;color:#15233d}#status{color:#60708a}@media(max-width:520px){body{padding:12px}.facts{grid-template-columns:1fr}.card{padding:22px}.user-code-row{align-items:stretch;flex-direction:column}.copy-code{align-self:center}}
  </style></head><body>${input.main}${input.script ? `<script type="module" src="${input.script}"></script>` : ""}</body></html>`;
}

function consentStateStrings(locale: SupportedLocale, clientName: string) {
  return {
    approved: {
      title: gt(locale, "oauth.consent.state.approved.title"),
      detail: gt(locale, "oauth.consent.state.approved.detail", { clientName }),
    },
    denied: {
      title: gt(locale, "oauth.consent.state.denied.title"),
      detail: gt(locale, "oauth.consent.state.denied.detail"),
    },
    expired: {
      title: gt(locale, "oauth.consent.state.expired.title"),
      detail: gt(locale, "oauth.consent.state.expired.detail"),
    },
    done: {
      title: gt(locale, "oauth.consent.state.done.title"),
      detail: gt(locale, "oauth.consent.state.done.detail"),
    },
  };
}

/**
 * The block that replaces the code and QR once a request has left `pending`,
 * so a person who reloads the page after deciding sees the outcome, never a
 * code that no longer does anything. The consent controller renders the same
 * states in place when its poll sees the change.
 */
function renderConsentStateBlock(
  status: AuthorizationRequestPublic["status"],
  clientName: string,
  locale: SupportedLocale,
): string {
  const strings = consentStateStrings(locale, clientName);
  const state =
    status === "approved"
      ? strings.approved
      : status === "denied"
        ? strings.denied
        : status === "expired"
          ? strings.expired
          : strings.done;
  return `<div class="state" data-authorization-state="${status}" role="status"><strong>${escapeHtml(state.title)}</strong><span>${escapeHtml(state.detail)}</span></div>`;
}

export function renderConsentPage(input: {
  handle: string;
  request: AuthorizationRequestPublic;
  nonce: string;
  locale?: SupportedLocale;
}): string {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const request = input.request;
  const approval = `<div class="code" data-authorization-approval><span>${escapeHtml(gt(locale, "oauth.consent.scanPrompt"))}</span><div class="authorization-qr"><canvas data-authorization-qr role="img" aria-label="${escapeHtml(gt(locale, "oauth.consent.qrAria"))}">${escapeHtml(gt(locale, "oauth.consent.qrFallback"))}</canvas><span data-authorization-qr-error role="status" hidden>${escapeHtml(gt(locale, "oauth.consent.qrUnavailable"))}</span></div><span>${escapeHtml(gt(locale, "oauth.consent.codePrompt"))}</span><div class="user-code-row"><strong data-user-code>${escapeHtml(request.userCode)}</strong><button type="button" class="copy-code" data-copy-user-code aria-label="${escapeHtml(gt(locale, "oauth.consent.copyCodeAria"))}"><svg class="copy-code-idle" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><svg class="copy-code-done" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6 9 17l-5-5"/></svg></button></div><span>${escapeHtml(gt(locale, "oauth.consent.stepsHint"))}</span></div>`;
  const pending = request.status === "pending";
  const outcome = pending
    ? approval
    : renderConsentStateBlock(request.status, request.clientName, locale);
  const connectLink = `<a href="/portal/settings/access/connect">${escapeHtml(gt(locale, "oauth.consent.connectLinkText"))}</a>`;
  const status = pending
    ? gt(locale, "oauth.consent.expiresStatus", {
        expiresAt: escapeHtml(new Date(request.expiresAt).toLocaleString(locale)),
        link: connectLink,
      })
    : "";
  const intro = gt(locale, "oauth.consent.intro", {
    clientNameBold: `<strong>${escapeHtml(request.clientName)}</strong>`,
  });
  const stateI18n = escapeHtml(JSON.stringify(consentStateStrings(locale, request.clientName)));
  const main = `<main class="card" id="oauth-consent-root" data-handle="${escapeHtml(input.handle)}" data-client-name="${escapeHtml(request.clientName)}" data-status="${request.status}" data-completes-in-client="${request.requiresAnswer ? "true" : "false"}" data-state-i18n="${stateI18n}"><div class="eyebrow">${escapeHtml(gt(locale, "oauth.consent.eyebrow"))}</div><h1>${escapeHtml(gt(locale, "oauth.consent.heading", { clientName: request.clientName }))}</h1><p>${intro}</p><div class="facts"><div class="fact"><b>${escapeHtml(gt(locale, "oauth.consent.factResource"))}</b>${escapeHtml(request.resource)}</div><div class="fact"><b>${escapeHtml(gt(locale, "oauth.consent.factRedirects"))}</b>${escapeHtml(request.redirectOrigin)}</div></div><div data-authorization-outcome>${outcome}</div><p id="status">${status}</p></main>`;
  return consentDocument({
    title: gt(locale, "oauth.consent.title", { clientName: request.clientName }),
    nonce: input.nonce,
    main,
    script: "/portal/js/oauth-consent-controller.js",
    locale,
  });
}

/**
 * The page for a link whose request the gateway no longer holds.
 *
 * Expired and already-decided requests both leave nothing to look up, so the
 * page names both without claiming to know which; the one thing it can say
 * for certain is that this link will not work again and where a new code
 * comes from.
 */
export function renderConsentGonePage(input: { nonce: string; locale?: SupportedLocale }): string {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const link = `<a href="/portal/settings/access/connect">${escapeHtml(gt(locale, "oauth.consent.connectLinkText"))}</a>`;
  const main = `<main class="card"><div class="eyebrow">${escapeHtml(gt(locale, "oauth.consent.eyebrow"))}</div><h1>${escapeHtml(gt(locale, "oauth.consent.gone.heading"))}</h1><p>${escapeHtml(gt(locale, "oauth.consent.gone.p1"))}</p><p>${gt(locale, "oauth.consent.gone.p2", { link })}</p></main>`;
  return consentDocument({
    title: gt(locale, "oauth.consent.gone.title"),
    nonce: input.nonce,
    main,
    locale,
  });
}

/**
 * The page for a completion the client won: it polled the same request and
 * collected its code first, so the browser has nothing left to deliver.
 */
export function renderConsentFinishedPage(input: {
  nonce: string;
  locale?: SupportedLocale;
}): string {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const main = `<main class="card"><div class="eyebrow">${escapeHtml(gt(locale, "oauth.consent.eyebrow"))}</div><h1>${escapeHtml(gt(locale, "oauth.consent.finished.heading"))}</h1><p>${escapeHtml(gt(locale, "oauth.consent.finished.body"))}</p></main>`;
  return consentDocument({
    title: gt(locale, "oauth.consent.finished.title"),
    nonce: input.nonce,
    main,
    locale,
  });
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[character]!,
  );
}
