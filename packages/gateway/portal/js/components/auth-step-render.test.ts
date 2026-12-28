// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// DOMPurify needs a browser DOM; real sanitization is checked in browser validation.
vi.mock("dompurify", () => ({ default: { sanitize: (value: string) => value } }));
// @ts-expect-error — portal modules are plain JS.
import { AuthStep } from "./auth-flow.js";

const GATEWAY = "https://omnesis.example.com/oauth/callback";
const PAGE = "https://signin.example.com/return";
const LOCALHOST = "http://localhost:3000/oauth2callback";
const WAYS = [
  { via: "gateway", address: GATEWAY, skip: [PAGE, "localhost"], current: true },
  { via: "page", address: PAGE, skip: [GATEWAY, "localhost"], passedOver: true },
  { via: "loopback", address: LOCALHOST, skip: [GATEWAY, PAGE] },
];

let host: HTMLElement;
beforeEach(() => {
  const parsed = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  Object.defineProperty(parsed.window, "location", {
    value: new URL("https://omnesis.example.com/portal/sources/add"),
    configurable: true,
  });
  host = document.querySelector("main")!;
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
});

async function show(state: Record<string, unknown>, props: Record<string, unknown> = {}) {
  await act(async () => {
    render(h(AuthStep, { descriptor: {}, state: { flowId: "f", ...state }, collectorName: "studio", ...props }), host);
  });
}
const redirect = (over: Record<string, unknown> = {}) => ({
  challenge: {
    id: "c1",
    kind: "redirect",
    title: "Sign in to Example",
    url: "https://accounts.example.com/authorize",
    via: "gateway",
    catchable: true,
    expectsAnswer: true,
    ways: WAYS,
    ...over,
  },
});
const rows = () => [...host.querySelectorAll<HTMLElement>(".add-source-way")];
const row = (name: string) => rows().find((r) => r.textContent!.includes(name))!;
const press = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new window.Event("click", { bubbles: false }));
  });

describe("a sign-in that did not come back", () => {
  test("lists every way with its address, the one in use and the one skipped marked", async () => {
    await show(redirect());
    expect(rows()).toHaveLength(4);
    expect(row("Your gateway").textContent).toContain(GATEWAY);
    expect(row("Your gateway").textContent).toContain("Using this one");
    expect(row("Your gateway").hasAttribute("disabled")).toBe(true);
    expect(row("Omnesis sign-in page").textContent).toContain("Skipped last time");
    expect(row("studio").textContent).toContain(LOCALHOST);
  });

  test("starts over on the way that is picked", async () => {
    const onOtherWay = vi.fn();
    await show(redirect(), { onOtherWay });
    await press(row("Omnesis sign-in page"));
    expect(onOtherWay).toHaveBeenCalledWith([GATEWAY, "localhost"]);
  });

  test("shows the box for the address only once pasting is chosen", async () => {
    await show(redirect());
    expect(host.querySelector("form")).toBeNull();
    await press(row("Paste it yourself"));
    expect(host.querySelector("form input")).not.toBeNull();
    // Pasting is what is being used now.
    expect(row("Your gateway").textContent).not.toContain("Using this one");
    await press(row("Paste it yourself"));
    expect(row("Your gateway").textContent).toContain("Using this one");
  });

  test("still offers the next way of a collector that lists none", async () => {
    const onOtherWay = vi.fn();
    await show(redirect({ ways: undefined, otherWay: [GATEWAY] }), { onOtherWay });
    await press(row("Try another way"));
    expect(onOtherWay).toHaveBeenCalledWith([GATEWAY]);
  });
});

test("a sign-in that ends on another computer offers going there and pasting side by side", async () => {
  await show(redirect({ via: "loopback", ways: undefined }));
  const titles = [...host.querySelectorAll(".add-source-finish h4")].map((el) => el.textContent);
  expect(titles).toEqual(["Finish on studio", "Finish in this browser"]);
  expect(host.querySelector(".add-source-finish form input")).not.toBeNull();
  expect(host.querySelector("details")).toBeNull();
});

describe("a sign-in that connected nothing", () => {
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === label);

  test("declining is no failure and can be tried again", async () => {
    const onRetry = vi.fn();
    await show({ done: true, error: "Nothing was connected.", code: "denied" }, { onRetry });
    expect(host.textContent).toContain("Sign-in cancelled");
    expect(host.textContent).toContain("Nothing was connected.");
    expect(host.querySelector(".error")).toBeNull();
    await press(button("Try again")!);
    expect(onRetry).toHaveBeenCalled();
  });

  test("a refusal that says why keeps its reason and what to do", async () => {
    const state = { done: true, error: "The code expired.", remedy: "Start again.", code: "denied" };
    await show(state, { onRetry: vi.fn() });
    expect(host.textContent).toContain("Nothing was connected");
    expect(host.textContent).toContain("The code expired.");
    expect(host.textContent).toContain("Start again.");
    expect(host.textContent).not.toContain("Sign-in cancelled");
    expect(host.querySelector(".error")).toBeNull();
  });

  test("a refused client ID or secret leads to entering them again", async () => {
    const onEnterAgain = vi.fn();
    const state = { done: true, error: "The secret is wrong.", remedy: "Copy both again.", code: "credential-rejected" };
    await show(state, { onEnterAgain, onRetry: vi.fn() });
    expect(host.textContent).toContain("Copy both again.");
    expect(button("Try again")).toBeUndefined();
    await press(button("Enter them again")!);
    expect(onEnterAgain).toHaveBeenCalled();
  });

  test("a source without a form for them can only be tried again", async () => {
    await show({ done: true, error: "Wrong password.", code: "credential-rejected" }, { onRetry: vi.fn() });
    expect(button("Enter them again")).toBeUndefined();
    expect(button("Try again")).toBeDefined();
  });
});
