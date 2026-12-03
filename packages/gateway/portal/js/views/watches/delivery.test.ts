// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// How a connected app's watch page says where firings go, what became of
// each, and what a Send test came back with. All fixture data is invented.

import { describe, expect, test } from "vitest";

import {
  firingStateChip,
  firingStateDetail,
  routeTestSummary,
  watchRouteText,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./delivery.js";

describe("a watch's route", () => {
  test("names the watch's own hook first, by format", () => {
    expect(
      watchRouteText({ kind: "watch_hook", format: "signed", host: "hooks.example.com", suspended: false }),
    ).toBe("Firings go to this watch's webhook at hooks.example.com, before any other route.");
    expect(
      watchRouteText({ kind: "watch_hook", format: "claude_task", host: "api.anthropic.com", suspended: false }),
    ).toBe("Firings go to this watch's Claude task, before any other route.");
    expect(
      watchRouteText({ kind: "watch_hook", format: "signed", host: "hooks.example.com", suspended: true }),
    ).toContain("save it again below");
  });

  test("names the webhook's host, and says when it is suspended", () => {
    expect(watchRouteText({ kind: "webhook", host: "hooks.example.com", suspended: false })).toBe(
      "Firings go to the webhook at hooks.example.com.",
    );
    expect(watchRouteText({ kind: "webhook", host: "hooks.example.com", suspended: true })).toContain(
      "suspended",
    );
  });

  test("names the connection's hook when no webhook of the keeper takes the firings", () => {
    expect(watchRouteText({ kind: "hook", host: "agents.example.com", suspended: false })).toBe(
      "Firings go to the connection's hook at agents.example.com, set in Settings → Access.",
    );
    expect(watchRouteText({ kind: "hook", host: "agents.example.com", suspended: true })).toContain(
      "save it again",
    );
    expect(
      routeTestSummary({
        route: { kind: "hook", host: "agents.example.com", suspended: false },
        results: [{ host: "agents.example.com", delivered: true }],
      }),
    ).toEqual({ tone: "success", text: "The hook at agents.example.com accepted the test." });
  });

  test("says the owner is told when nothing receives the firings", () => {
    expect(watchRouteText({ kind: "none" })).toContain("Omnesis tells you");
  });
});

describe("a firing's delivery state", () => {
  test("handled is the one good end; giving up and having no route are failures", () => {
    expect(firingStateChip("handled")).toEqual({ label: "Handled", tone: "success" });
    expect(firingStateChip("gave_up").tone).toBe("error");
    expect(firingStateChip("no_route").tone).toBe("error");
    expect(firingStateChip("something new").label).toBe("Unknown");
    expect(firingStateChip("untracked").label).toBe("Not tracked");
  });

  test("a received firing nobody handled says the owner was told", () => {
    expect(firingStateDetail({ state: "delivered", ownerToldAt: null })).toBe(
      "Received; no agent has asked Omnesis about it yet.",
    );
    expect(firingStateDetail({ state: "delivered", ownerToldAt: 1_800_000_000_000 })).toContain(
      "you were told",
    );
  });
});

describe("a Send test", () => {
  test("reports one accepting webhook by host", () => {
    expect(
      routeTestSummary({
        route: { kind: "webhook", host: "hooks.example.com", suspended: false },
        results: [{ host: "hooks.example.com", delivered: true }],
      }),
    ).toEqual({ tone: "success", text: "The webhook at hooks.example.com accepted the test." });
  });

  test("names each webhook that refused it, with why", () => {
    expect(
      routeTestSummary({
        route: { kind: "webhook", host: "a.example.com", suspended: false },
        results: [
          { host: "a.example.com", delivered: true },
          { host: "b.example.org", delivered: false, failure: "HTTP 500" },
        ],
      }),
    ).toEqual({ tone: "error", text: "b.example.org did not accept it: HTTP 500" });
  });

  test("says nothing was sent without a route", () => {
    expect(routeTestSummary({ route: { kind: "none" }, results: [] })?.tone).toBe("error");
    expect(routeTestSummary(null)).toBeNull();
  });
});
