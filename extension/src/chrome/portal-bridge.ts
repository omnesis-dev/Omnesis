// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  SIGN_IN_PROTOCOL_VERSION,
  SIGN_IN_SOURCE,
  readPortalMessage,
  readSignInReturned,
  type ExtensionMessage,
  type PortalRelay,
} from "./sign-in-messages.js";

export interface PortalBridgeEnvironment {
  window: Pick<Window, "addEventListener" | "removeEventListener" | "postMessage">;
  origin: string;
  runtime: Pick<typeof chrome.runtime, "id" | "sendMessage" | "onMessage">;
}

/**
 * Carries sign-in messages between the portal page and the worker. It decides
 * nothing: the worker checks that this page is the paired gateway's, and a page
 * it refuses hears nothing back.
 */
export function startPortalBridge({ window, origin, runtime }: PortalBridgeEnvironment): void {
  /** The sign-ins this document asked for; a reloaded page no longer takes theirs. */
  const expected = new Set<string>();

  const post = (message: ExtensionMessage): void =>
    window.postMessage({ source: SIGN_IN_SOURCE, ...message }, origin);

  const onPageMessage = (event: MessageEvent): void => {
    if (event.source !== window || event.origin !== origin) return;
    if ((event.data as { source?: unknown } | null)?.source !== SIGN_IN_SOURCE) return;
    // An update or removal of the extension leaves this script without a worker.
    if (runtime.id === undefined) {
      window.removeEventListener("message", onPageMessage);
      return;
    }
    const message = readPortalMessage(event.data);
    if (message) void relay(message);
  };

  async function relay(message: Exclude<ReturnType<typeof readPortalMessage>, null>) {
    const { id } = message;
    // Before the worker knows: the address may come back before its answer does.
    if (message.type === "expect") expected.add(id);
    else if (message.type !== "hello") expected.delete(id);
    const accepted = await runtime
      .sendMessage({ type: "portal-sign-in", message } satisfies PortalRelay)
      .catch(() => false);
    if (accepted === true && message.type === "hello") {
      post({ type: "ready", id, version: SIGN_IN_PROTOCOL_VERSION });
    } else if (accepted === true && message.type === "expect") {
      post({ type: "expecting", id });
    } else if (message.type === "expect") {
      expected.delete(id);
    }
  }

  window.addEventListener("message", onPageMessage);
  runtime.onMessage.addListener((value, sender, respond) => {
    const returned = readSignInReturned(value);
    if (!returned || sender.id !== runtime.id || !expected.delete(returned.id)) return;
    post({ type: "returned", id: returned.id, address: returned.address });
    respond(true);
  });
}
