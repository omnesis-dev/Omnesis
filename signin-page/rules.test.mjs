// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, test } from "vitest";
import { signInPageStart } from "../packages/core/src/sign-in-return.ts";
import { PROVIDERS } from "./public/providers.js";
import { finish, start } from "./public/rules.js";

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
    expect(end("?code=4%2Fabc&state=s-1&scope=a+b&authuser=0")).toEqual({
      kind: "gateway",
      url: `${GATEWAY}/oauth/callback?code=4%2Fabc&state=s-1&scope=a+b`,
    });
    expect(storage.size).toBe(0);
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
