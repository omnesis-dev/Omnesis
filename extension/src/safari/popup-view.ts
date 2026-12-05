// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { normalizeCaptureDomain } from "@omnesis/provider-web/capture-policy";
import { applyDocumentTranslations, et, resolveExtensionLocale } from "../i18n/index.js";
import type { CaptureContentStatus, CaptureExclusionReason } from "../chrome/messages.js";
import type { SafariPopupAck, SafariPopupMessage, SafariStatus } from "./messages.js";

export const PAUSE_ONE_HOUR_MS = 60 * 60 * 1000;

export type PopupState = "loading" | "unpaired" | "capturing" | "paused" | "waiting" | "blocked";

/**
 * What the open page's own script says about itself: `absent` when Safari has
 * not let the extension onto the page, so no script is there to answer.
 */
export type PageCapture = CaptureContentStatus | "absent" | "unknown";

export interface PopupModel {
  state: PopupState;
  headline: string;
  detail: string;
  footnote: string;
  /** The open page's site and whether the capture settings exclude it. */
  site: { domain: string; excluded: boolean } | null;
  showPause: boolean;
  showResume: boolean;
}

/** The site a page belongs to, when it is one capture could ever apply to. */
export function siteOf(pageUrl: string | undefined): string {
  if (!pageUrl) return "";
  try {
    const url = new URL(pageUrl);
    return url.protocol === "https:" ? normalizeCaptureDomain(url.hostname) : "";
  } catch {
    return "";
  }
}

/**
 * Reasons a page gives that the gateway's own state already answers. The page
 * learns of a change after the popup does, so its copy of these is not shown.
 */
const GATEWAY_STATE_REASONS: ReadonlySet<CaptureExclusionReason> = new Set([
  "paused",
  "excluded-domain",
  "unpaired",
  "no-policy",
]);

function coveredBy(domain: string, excluded: readonly string[]): string | null {
  return excluded.find((entry) => domain === entry || domain.endsWith(`.${entry}`)) ?? null;
}

function timeOfDay(at: number, locale: string): string {
  return new Date(at).toLocaleTimeString(locale === "en" ? [] : locale, {
    hour: "numeric",
    minute: "2-digit",
  });
}

export function popupModel(
  status: SafariStatus | null,
  pageUrl: string | undefined,
  now: number,
  page: PageCapture = "unknown",
): PopupModel {
  const locale = resolveExtensionLocale();
  const none = { site: null, showPause: false, showResume: false };
  if (!status) {
    return {
      state: "loading",
      headline: et("safari.checking", undefined, locale),
      detail: "",
      footnote: "",
      ...none,
    };
  }
  if (!status.paired) {
    return {
      state: "unpaired",
      headline: et("safari.unpairedHeadline", undefined, locale),
      detail: et("safari.unpairedDetail", undefined, locale),
      footnote: "",
      ...none,
    };
  }
  const domain = siteOf(pageUrl);
  const excludedBy = domain ? coveredBy(domain, status.excludedDomains) : null;
  const site = domain ? { domain: excludedBy ?? domain, excluded: excludedBy !== null } : null;
  const waiting =
    status.queued > 0 ? et("safari.queuedWaiting", { count: status.queued }, locale) : "";
  const last =
    status.lastCapturedAt !== undefined && now - status.lastCapturedAt < 24 * 60 * 60 * 1000
      ? et("safari.lastSavedAt", { time: timeOfDay(status.lastCapturedAt, locale) }, locale)
      : "";
  const footnote = [waiting, last].filter(Boolean).join(" ");
  if (!status.policyKnown) {
    return {
      state: "waiting",
      headline: et("safari.waitingPolicyHeadline", undefined, locale),
      detail: et("safari.waitingPolicyDetail", { gatewayHost: status.gatewayHost }, locale),
      footnote,
      site: null,
      showPause: false,
      showResume: false,
    };
  }
  if (status.paused) {
    return {
      state: "paused",
      headline: et("safari.pausedHeadline", undefined, locale),
      detail:
        status.pausedUntil !== undefined
          ? et("safari.pausedUntil", { time: timeOfDay(status.pausedUntil, locale) }, locale)
          : et("safari.pausedIndefinite", undefined, locale),
      footnote,
      site,
      showPause: false,
      showResume: true,
    };
  }
  if (status.refused) {
    return {
      state: "waiting",
      headline: et("safari.refusedHeadline", undefined, locale),
      detail: et("safari.refusedDetail", undefined, locale),
      footnote,
      site,
      showPause: false,
      showResume: false,
    };
  }
  if (!status.reachable) {
    return {
      state: "waiting",
      headline: et("safari.unreachableHeadline", undefined, locale),
      detail: et("safari.unreachableDetail", { gatewayHost: status.gatewayHost }, locale),
      footnote,
      site,
      showPause: true,
      showResume: false,
    };
  }
  const capturing = { footnote, site, showPause: true, showResume: false };
  if (site?.excluded) {
    return {
      state: "capturing",
      headline: et("safari.siteExcludedHeadline", undefined, locale),
      detail: et("safari.connectedTo", { gatewayHost: status.gatewayHost }, locale),
      ...capturing,
    };
  }
  if (site && page === "absent") {
    return {
      state: "blocked",
      headline: et("safari.blockedHeadline", undefined, locale),
      detail: et("safari.blockedDetail", undefined, locale),
      ...capturing,
    };
  }
  if (
    site &&
    page !== "unknown" &&
    page !== "absent" &&
    page.state === "excluded" &&
    !(page.reason && GATEWAY_STATE_REASONS.has(page.reason))
  ) {
    return {
      state: "capturing",
      headline: et("safari.pageExcludedHeadline", undefined, locale),
      detail:
        page.reason === "sensitive-field"
          ? et("safari.sensitiveFieldDetail", undefined, locale)
          : et("safari.connectedTo", { gatewayHost: status.gatewayHost }, locale),
      ...capturing,
    };
  }
  return {
    state: "capturing",
    headline: et("safari.capturingHeadline", undefined, locale),
    detail: et("safari.connectedTo", { gatewayHost: status.gatewayHost }, locale),
    ...capturing,
  };
}

export interface PopupDeps {
  document: Document;
  send: (message: SafariPopupMessage) => Promise<SafariPopupAck | undefined>;
  activePageUrl: () => Promise<string | undefined>;
  /** Ask the open page's script for its capture state; rejects when no script is there. */
  pageCapture: () => Promise<CaptureContentStatus | undefined>;
  now: () => number;
}

/** Wire the popup's markup to the background. Returns once the first status is shown. */
export async function startPopup(deps: PopupDeps): Promise<void> {
  const { document: doc } = deps;
  applyDocumentTranslations(doc);
  const byId = <T extends HTMLElement>(id: string): T => {
    const node = doc.getElementById(id);
    if (!node) throw new Error(`popup markup is missing #${id}`);
    return node as T;
  };
  const headline = byId("headline");
  const detail = byId("detail");
  const footnote = byId("footnote");
  const error = byId("error");
  const siteCard = byId("site");
  const siteDomain = byId("site-domain");
  const siteToggle = byId<HTMLButtonElement>("site-toggle");
  const pauseCard = byId("pause");
  const pauseHour = byId<HTMLButtonElement>("pause-hour");
  const pauseOpen = byId<HTMLButtonElement>("pause-open");
  const resume = byId<HTMLButtonElement>("resume");
  const buttons = [siteToggle, pauseHour, pauseOpen, resume];

  const pageUrl = await deps.activePageUrl().catch(() => undefined);
  const page: PageCapture = await deps.pageCapture().then(
    (answer) => answer ?? "absent",
    () => "absent" as const,
  );
  let model = popupModel(null, pageUrl, deps.now(), page);

  function render(status: SafariStatus | null): void {
    model = popupModel(status, pageUrl, deps.now(), page);
    doc.body.dataset["state"] = model.state;
    headline.textContent = model.headline;
    detail.textContent = model.detail;
    footnote.textContent = model.footnote;
    siteCard.hidden = model.site === null;
    if (model.site) {
      siteDomain.textContent = model.site.domain;
      siteToggle.textContent = model.site.excluded
        ? et("safari.includeSite")
        : et("safari.excludeSite");
    }
    pauseCard.hidden = !model.showPause && !model.showResume;
    pauseHour.hidden = !model.showPause;
    pauseOpen.hidden = !model.showPause;
    resume.hidden = !model.showResume;
  }

  async function run(message: SafariPopupMessage): Promise<void> {
    error.hidden = true;
    for (const button of buttons) button.disabled = true;
    try {
      const ack = await deps.send(message);
      if (ack?.ok) render(ack.status);
      else {
        error.textContent = ack?.reason ?? et("safari.appNoAnswer");
        error.hidden = false;
      }
    } catch {
      error.textContent = et("safari.appNoAnswer");
      error.hidden = false;
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  }

  siteToggle.addEventListener("click", () => {
    if (!model.site) return;
    void run({
      type: model.site.excluded ? "safari-include" : "safari-exclude",
      domain: model.site.domain,
    });
  });
  pauseHour.addEventListener("click", () => {
    void run({ type: "safari-set-pause", until: deps.now() + PAUSE_ONE_HOUR_MS });
  });
  pauseOpen.addEventListener("click", () => {
    void run({ type: "safari-set-pause", until: null });
  });
  resume.addEventListener("click", () => {
    void run({ type: "safari-resume" });
  });

  render(null);
  await run({ type: "safari-status" });
}
