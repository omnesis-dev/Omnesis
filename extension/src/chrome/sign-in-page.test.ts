// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadPage } from "./page-test-fakes.js";
import { SIGN_IN_STATE_KEY, type SignInTicket } from "./sign-in-messages.js";
import { initSignInPage } from "./sign-in-page.js";

type Changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;

async function open(stored: SignInTicket[]) {
  const { document } = loadPage("sign-in.html");
  let changed: Changed = () => undefined;
  await initSignInPage(document, "ticket", {
    session: { get: () => Promise.resolve({ [SIGN_IN_STATE_KEY]: stored }) },
    onChanged: { addListener: (listener: Changed) => void (changed = listener) },
  } as unknown as Parameters<typeof initSignInPage>[2]);
  return {
    change: (newValue?: SignInTicket[]) =>
      changed({ [SIGN_IN_STATE_KEY]: { newValue } }, "session"),
    shown: () => [
      document.body.dataset.state,
      document.getElementById("title")!.textContent,
      document.getElementById("detail")!.textContent,
    ],
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("says it is finishing until the portal says it is done", async () => {
  const page = await open([{ ticket: "ticket" }]);
  expect(page.shown()[0]).toBe("finishing");
  page.change([{ ticket: "other", outcome: "failed" }, { ticket: "ticket" }]);
  expect(page.shown()[0]).toBe("finishing");
  page.change([{ ticket: "ticket", outcome: "done" }]);
  expect(page.shown()).toEqual(["done", "Signed in", "You can close this tab."]);
  page.change(undefined);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(page.shown()[0]).toBe("done");
});

it("sends the person to the portal when finishing takes long, and still shows the end", async () => {
  const page = await open([{ ticket: "ticket" }]);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(page.shown()[0]).toBe("slow");
  page.change([{ ticket: "ticket", outcome: "refused" }]);
  expect(page.shown()[0]).toBe("refused");
});

it("says the sign-in did not finish when its portal goes away", async () => {
  const page = await open([{ ticket: "ticket" }]);
  page.change(undefined);
  expect(page.shown()[0]).toBe("failed");
});

it("shows an outcome already there, and that an unknown sign-in is over", async () => {
  expect((await open([{ ticket: "ticket", outcome: "done" }])).shown()[0]).toBe("done");
  expect((await open([])).shown()[0]).toBe("over");
});
