// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// What an approved agent still has to do. All fixture data is invented.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// @ts-expect-error — portal is plain JS without sibling declarations.
import { SIGN_IN_REFRESH_MS, SignInProgress, approvedAgent, signInProgress, useSignInProgress } from "./sign-in-progress.js";

const NOW = 1_777_000_000_000;
const signIn = (id: string, extra: object = {}) =>
  ({ id, status: "active", createdAt: NOW, lastUsedAt: null, revokedAt: null, ...extra });
const owner = (id: string, ...credentials: object[]) => ({ id, grants: [{ credentials }] });

describe("how far an approved agent is", () => {
  const before = signIn("before", { lastUsedAt: NOW });
  const added = approvedAgent({ principals: [owner("old", before)] });
  const replacing = approvedAgent({ principals: [owner("old", before)] }, "old");

  test("waits until a sign-in that was not there finishes, and says when it is used", () => {
    const old = owner("old", signIn("before", { lastUsedAt: NOW + 5 }));
    expect(signInProgress({ principals: [old] }, added)).toEqual({ state: "waiting" });
    expect(signInProgress({ principals: [old, owner("new", signIn("a", { status: "pending" }))] }, added))
      .toEqual({ state: "waiting" });
    expect(signInProgress({ principals: [old, owner("new", signIn("a", { revokedAt: NOW }))] }, added))
      .toEqual({ state: "waiting" });
    expect(signInProgress({ principals: [old, owner("new", signIn("a"))] }, added)).toEqual({ state: "signed-in" });
    expect(signInProgress({ principals: [old, owner("new", signIn("a", { lastUsedAt: NOW + 9 }))] }, added))
      .toEqual({ state: "reached", usedAt: NOW + 9 });
  });

  test("counts only the new sign-in of the connection that was taken over", () => {
    const other = owner("other", signIn("b", { lastUsedAt: NOW + 9 }));
    expect(signInProgress({ principals: [owner("old", before), other] }, replacing)).toEqual({ state: "waiting" });
    expect(signInProgress({ principals: [owner("old", before, signIn("a")), other] }, replacing))
      .toEqual({ state: "signed-in" });
  });
});

describe("following it", () => {
  let host: HTMLElement;
  let hook: { progress: { state: string } | null; follow: (agent: object | null) => void };
  const read = vi.fn();
  const originalDocument = globalThis.document;

  beforeEach(async () => {
    vi.useFakeTimers();
    read.mockReset();
    const { document } = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document });
    host = document.querySelector("#root") as unknown as HTMLElement;
    function Page() {
      hook = useSignInProgress(read, { enabled: true });
      return hook.progress ? h(SignInProgress, { progress: hook.progress }) : null;
    }
    await act(() => render(h(Page, {}), host));
  });
  afterEach(async () => {
    await act(() => render(null, host));
    globalThis.document = originalDocument;
    vi.useRealTimers();
  });
  const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(SIGN_IN_REFRESH_MS); });

  test("reads only after an approval, admits it cannot tell, recovers, and stops once the library was reached", async () => {
    await poll();
    expect(read).not.toHaveBeenCalled();
    await act(() => hook.follow(approvedAgent({ principals: [] })));
    expect(host.textContent).toContain("Finish signing in from your assistant.");
    read.mockResolvedValue(null);
    await poll();
    expect(host.textContent).toContain("Finish signing in from your assistant.");
    await poll();
    expect(host.textContent).toContain("could not confirm whether the assistant signed in");
    read.mockResolvedValue({ principals: [owner("new", signIn("a"))] });
    await poll();
    expect(host.textContent).toContain("Connected");
    expect(host.textContent).toContain("ask it to use Omnesis");
    read.mockResolvedValue({ principals: [owner("new", signIn("a", { lastUsedAt: Date.now() }))] });
    await poll();
    expect(host.textContent).toContain("It last reached your library");
    const reads = read.mock.calls.length;
    await poll();
    expect(read).toHaveBeenCalledTimes(reads);
  });
});
