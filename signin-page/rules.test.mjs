// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, test } from "vitest";
import { signInPageStart } from "../packages/core/src/sign-in-return.ts";
import { PROVIDERS } from "./public/providers.js";
import { finish, handOver, spend, start } from "./public/rules.js";

const PAGE = "https://signin.example.com/return";
const GATEWAY = "https://192.0.2.10:7600";

class MemoryStorage extends Map {
  get length() {
    return this.size;
  }
  key(index) {
    return [...this.keys()][index] ?? null;
  }
  getItem(key) {
    return this.get(key) ?? null;
  }
  setItem(key, value) {
    this.set(key, value);
  }
  removeItem(key) {
    this.delete(key);
  }
}

let storage;
beforeEach(() => {
  storage = new MemoryStorage();
});

function authorize(fields = {}, origin = "https://accounts.google.com") {
  const url = new URL("/o/oauth2/v2/auth", origin);
  url.search = new URLSearchParams({ state: "s-1", redirect_uri: PAGE, ...fields });
  return url.toString();
}

function begin(next = authorize(), to = GATEWAY, now = 0) {
  const link = new URL(signInPageStart(PAGE, next, to));
  return start({ hash: link.hash, returnAddress: PAGE, providers: PROVIDERS, storage, now });
}

const end = (search, now = 1_000) => finish({ search, storage, now });

describe("the sign-in page", () => {
  test("opens the provider and brings the code back to the gateway once", () => {
    expect(begin()).toBe(authorize());
    const result = end("?code=4%2Fabc&state=s-1&scope=a+b&authuser=0");
    expect(result).toEqual({
      kind: "gateway",
      state: "s-1",
      url: `${GATEWAY}/oauth/callback?code=4%2Fabc&state=s-1&scope=a+b`,
    });
    expect(storage.size).toBe(1);
    expect(spend(storage, "s-1")).toBe(true);
    expect(storage.size).toBe(0);
    expect(spend(storage, "s-1")).toBe(false);
    expect(end("?code=4%2Fabc&state=s-1")).toEqual({ kind: "lost" });
  });

  test("brings a refusal back, and a phone's sign-in to its app", () => {
    begin();
    expect(end("?error=access_denied&state=s-1").url).toBe(
      `${GATEWAY}/oauth/callback?state=s-1&error=access_denied`,
    );
    begin(authorize(), "app");
    expect(end("?code=abc&state=s-1")).toEqual({
      kind: "app",
      state: "s-1",
      url: "omnesis://sign-in?code=abc&state=s-1",
    });
  });

  test("keeps sign-ins to two gateways apart", () => {
    begin(authorize({ state: "a" }), "https://one.example.com");
    begin(authorize({ state: "b" }), "https://two.example.com");
    expect(end("?code=x&state=b").url).toMatch(/^https:\/\/two\.example\.com\//);
    expect(end("?code=x&state=a").url).toMatch(/^https:\/\/one\.example\.com\//);
  });

  test("opens nothing but a known provider that returns here", () => {
    expect(begin(authorize({}, "https://accounts.google.com.example.com"))).toBeNull();
    expect(begin(authorize({}, "http://accounts.google.com"))).toBeNull();
    expect(begin(authorize().replace("//", "//someone:x@"))).toBeNull();
    expect(begin(authorize({ redirect_uri: "https://other.example.com/return" }))).toBeNull();
    expect(begin(authorize({ state: "" }))).toBeNull();
    for (const to of ["javascript:alert(1)", "http://192.0.2.10", `${GATEWAY}/path`, ""]) {
      const hash = `#${new URLSearchParams({ to, next: authorize() })}`;
      expect(
        start({ hash, returnAddress: PAGE, providers: PROVIDERS, storage, now: 0 }),
      ).toBeNull();
    }
    expect(storage.size).toBe(0);
  });

  test("hands a sign-in over only from a page that is seen, and only once (#2389)", () => {
    begin(authorize(), "app");
    const sent = [];
    const shown = [];
    const page = () => {
      const listeners = [];
      const view = {
        isSeen: false,
        seen: () => view.isSeen,
        onChange: (listener) => listeners.push(listener),
        change(isSeen) {
          view.isSeen = isSeen;
          for (const listener of listeners) listener();
        },
      };
      const result = end("?code=abc&state=s-1");
      const tap = handOver({
        result,
        storage,
        view,
        go: (url) => sent.push(url),
        lost: () => shown.push("lost"),
      });
      return { view, tap };
    };
    // A link's preview loads the page where nobody sees it: it sends nothing
    // and leaves the entry for the load that follows the person's tap.
    const preview = page();
    expect(sent).toEqual([]);
    expect(storage.size).toBe(1);
    const real = page();
    real.view.change(true);
    expect(sent).toEqual(["omnesis://sign-in?code=abc&state=s-1"]);
    expect(storage.size).toBe(0);
    // Once sent, nothing sends it again by itself.
    real.view.change(false);
    real.view.change(true);
    expect(sent).toHaveLength(1);
    // A tap on the page's own link tries the app again, as a phone may open
    // it only from a tap.
    real.tap();
    expect(sent).toHaveLength(2);
    // The preview, opened afterwards, finds the sign-in already handed over.
    preview.view.change(true);
    expect(sent).toHaveLength(2);
    expect(shown).toEqual(["lost"]);
  });

  test("a page seen from the start, or tapped, hands the sign-in over at once", () => {
    const sent = [];
    const run = (isSeen) => {
      const result = end("?code=abc&state=s-1");
      return handOver({
        result,
        storage,
        view: { seen: () => isSeen, onChange: () => {} },
        go: (url) => sent.push(url),
        lost: () => sent.push("lost"),
      });
    };
    begin();
    run(true);
    expect(sent).toEqual([`${GATEWAY}/oauth/callback?code=abc&state=s-1`]);
    begin();
    const tap = run(false);
    expect(sent).toHaveLength(1);
    tap();
    expect(sent).toHaveLength(2);
    expect(storage.size).toBe(0);
  });

  test("forgets a sign-in nobody finished, and ignores an empty visit", () => {
    begin();
    expect(end("?code=x&state=s-1", 21 * 60_000)).toEqual({ kind: "lost" });
    expect(storage.size).toBe(0);
    expect(end("")).toEqual({ kind: "empty" });
    expect(end("?code=x&state=s-1&state=s-1")).toEqual({ kind: "empty" });
  });

  test("ships no third-party or inline script", () => {
    for (const name of ["start", "return"]) {
      const page = readFileSync(new URL(`public/${name}.html`, import.meta.url), "utf8");
      expect([...page.matchAll(/<script[^>]*>/g)].map(([tag]) => tag)).toEqual([
        '<script type="module" src="page.js">',
      ]);
      expect(page).not.toMatch(/https?:\/\/|style=|onclick/);
    }
  });
});
