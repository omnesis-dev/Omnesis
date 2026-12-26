// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  catchPlan,
  normalizeSignInPage,
  readReturn,
  readReturnAddress,
  signInPageStart,
  type CatchPlan,
  type SignInReturn,
} from "./sign-in-return.js";

interface Fixture {
  plans: Array<{ name: string; url: string; plan: CatchPlan | null }>;
  returns: {
    plan: CatchPlan;
    requests: Array<{
      name: string;
      method: string;
      host: string | null;
      target: string;
      result: SignInReturn;
    }>;
  };
  starts: Array<{ name: string; page: string; url: string; to: string; start: string | null }>;
}

const fixture = JSON.parse(
  readFileSync(new URL("../../../wire-fixtures/sign-in-return.json", import.meta.url), "utf8"),
) as Fixture;

describe("sign-in return rules", () => {
  test.each(fixture.plans)("plan: $name", ({ url, plan }) => {
    expect(catchPlan(url)).toEqual(plan);
  });

  test.each(fixture.returns.requests)("request: $name", ({ method, host, target, result }) => {
    expect(readReturn(fixture.returns.plan, { method, host: host ?? undefined, target })).toEqual(
      result,
    );
  });

  test.each(fixture.starts)("start: $name", ({ page, url, to, start }) => {
    expect(signInPageStart(page, url, to)).toBe(start);
  });

  test("reads the address of a redirect the browser could not open", () => {
    const { plan } = fixture.returns;
    expect(
      readReturnAddress(plan, "http://localhost:3000/oauth2callback?code=abc&state=s-1"),
    ).toEqual({ kind: "code", code: "abc" });
    for (const address of [
      "http://localhost:3001/oauth2callback?code=abc&state=s-1",
      "https://localhost:3000/oauth2callback?code=abc&state=s-1",
      "http://localhost:3000/other?code=abc&state=s-1",
      "about:blank",
      "",
    ])
      expect(readReturnAddress(plan, address)).toEqual({ kind: "ignored" });
  });

  test("a page may be plain http only on this computer", () => {
    expect(normalizeSignInPage(" https://signin.example.com/return ")).toBe(
      "https://signin.example.com/return",
    );
    expect(normalizeSignInPage("http://127.0.0.1:8080/return")).toBe(
      "http://127.0.0.1:8080/return",
    );
    for (const value of [
      undefined,
      "",
      "http://signin.example.com/return",
      "https://signin.example.com/return?x=1",
      "https://a:b@signin.example.com/return",
      "javascript:alert(1)//return",
    ])
      expect(normalizeSignInPage(value)).toBeNull();
  });
});
