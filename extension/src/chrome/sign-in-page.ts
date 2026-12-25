// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { applyDocumentTranslations, et, type ExtensionI18nKey } from "../i18n/index.js";
import { SIGN_IN_STATE_KEY, type SignInOutcome, type SignInTicket } from "./sign-in-messages.js";

/** How long the page says Omnesis is finishing before it sends the person to look. */
const PATIENCE_MS = 30_000;

type View = SignInOutcome | "finishing" | "slow" | "over";

const TEXT: Record<View, [title: ExtensionI18nKey, detail: ExtensionI18nKey]> = {
  finishing: ["chrome.signIn.finishing", "chrome.signIn.finishingDetail"],
  slow: ["chrome.signIn.slow", "chrome.signIn.slowDetail"],
  done: ["chrome.signIn.done", "chrome.signIn.closeTab"],
  refused: ["chrome.signIn.refused", "chrome.signIn.retryDetail"],
  failed: ["chrome.signIn.failed", "chrome.signIn.retryDetail"],
  over: ["chrome.signIn.over", "chrome.signIn.closeTab"],
};

/** The page a returned sign-in's tab becomes. Its address holds a ticket, never the sign-in's own. */
export async function initSignInPage(
  document: Document,
  ticket: string,
  storage: Pick<typeof chrome.storage, "session" | "onChanged">,
): Promise<void> {
  applyDocumentTranslations(document);
  const show = (view: View): void => {
    const [title, detail] = TEXT[view];
    document.body.dataset.state = view;
    document.title = et(title);
    document.getElementById("title")!.textContent = et(title);
    document.getElementById("detail")!.textContent = et(detail);
  };
  let settled = false;
  const read = (value: unknown): SignInTicket | undefined =>
    Array.isArray(value)
      ? (value as SignInTicket[]).find((signIn) => signIn.ticket === ticket)
      : undefined;
  const settle = (view: View): void => {
    settled = true;
    clearTimeout(slow);
    show(view);
  };
  const slow = setTimeout(() => show("slow"), PATIENCE_MS);

  show("finishing");
  storage.onChanged.addListener((changes, area) => {
    const change = changes[SIGN_IN_STATE_KEY];
    if (area !== "session" || !change || settled) return;
    const signIn = read(change.newValue);
    // Gone without an outcome: the portal tab closed, or this browser was unpaired.
    if (!signIn) settle("failed");
    else if (signIn.outcome) settle(signIn.outcome);
  });
  const stored = await storage.session?.get(SIGN_IN_STATE_KEY);
  if (settled) return;
  const signIn = read(stored?.[SIGN_IN_STATE_KEY]);
  if (!signIn) settle("over");
  else if (signIn.outcome) settle(signIn.outcome);
}
