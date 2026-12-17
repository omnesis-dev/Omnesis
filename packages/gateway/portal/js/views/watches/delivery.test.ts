// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// How a connected app's watch page says where firings go, what became of
// each, and what a Send test came back with. All fixture data is invented.

import { describe, expect, test } from "vitest";

import {
  connectionDeliveryRoute,
  firingDeliveryStatus,
  runtimeFiringDeliveryRecord,
  routeTestSummary,
  watchDeliveryRoute,
  watchRouteSummary,
  watchRouteText,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./delivery.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { formatPrivacyTimeOfDay } from "../shared/privacy-vocabulary.js";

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

  test("says firings wait for an app that checks for them, and that the owner hears of one left unasked", () => {
    expect(watchRouteText({ kind: "poll" })).toBe(
      "Firings wait in Omnesis until the app next checks for them. Omnesis tells you about one nobody asks about within 30 minutes.",
    );
    expect(watchRouteSummary({ kind: "poll" }, "deskbot 5")).toEqual({
      label: "deskbot 5 checks for firings",
      tone: "success",
    });
    expect(routeTestSummary({ route: { kind: "poll" }, results: [] })?.tone).toBe("error");
  });

  test("says the owner is told when nothing receives the firings", () => {
    expect(watchRouteText({ kind: "none" })).toContain("Omnesis tells you");
  });
});

describe("a firing's delivery state", () => {
  const app = "deskbot 5";
  const closed = { kind: "stream", open: false, lastConnectedAt: 1_800_000_000_000 };
  const time = (at: number) => formatPrivacyTimeOfDay(at);

  test("a firing for a closed stream waits for the app, and says since when", () => {
    expect(firingDeliveryStatus({ state: "sending" }, { route: closed, app })).toEqual({
      label: "Waiting for deskbot 5…",
      tone: "warning",
      detail: `No session connected since ${time(1_800_000_000_000)}. deskbot 5 gets it when a session starts.`,
    });
    expect(firingDeliveryStatus({ state: "sending" }, { route: { kind: "stream", open: false }, app }).detail)
      .toBe("No session of deskbot 5 is connected. It gets this when a session starts.");
    expect(firingDeliveryStatus({ state: "sending" }, { route: { kind: "webhook", host: "hooks.example.com" }, app }).label)
      .toBe("Sending to deskbot 5…");
  });

  test("a firing for an app that polls waits for its next check", () => {
    expect(firingDeliveryStatus({ state: "sending" }, { route: { kind: "poll" }, app })).toEqual({
      label: "Waiting for deskbot 5 to check",
      tone: "muted",
      detail:
        "deskbot 5 checks for new firings itself and gets this at its next check. Omnesis tells you if nobody asks about it within 30 minutes.",
    });
  });

  test("received and handled name the app and the time; handled says when it was received", () => {
    expect(firingDeliveryStatus({ state: "delivered", deliveredAt: 1_800_000_000_000 }, { app })).toEqual({
      label: `Received by deskbot 5 at ${time(1_800_000_000_000)}`,
      tone: "success",
      detail: "deskbot 5 has not asked Omnesis about it yet.",
    });
    expect(firingDeliveryStatus({ state: "delivered", ownerToldAt: 1 }, { app }).detail).toContain("you were told");
    expect(
      firingDeliveryStatus({ state: "handled", deliveredAt: 1_800_000_000_000, handledAt: 1_800_000_060_000 }, { app }),
    ).toEqual({
      label: `deskbot 5 asked Omnesis about it at ${time(1_800_000_060_000)}`,
      tone: "success",
      detail: `deskbot 5 received it at ${time(1_800_000_000_000)}.`,
    });
    expect(firingDeliveryStatus({ state: "handled" }, { app }).detail).toBeNull();
  });

  test("without an app name it says the app; failures and unknown states stay named", () => {
    expect(firingDeliveryStatus({ state: "delivered" }).label).toBe("Received by the app");
    expect(firingDeliveryStatus({ state: "gave_up" })).toMatchObject({ label: "Gave up", tone: "error" });
    expect(firingDeliveryStatus({ state: "gave_up", gaveUpAt: 1_800_000_000_000 }).label)
      .toBe(`Gave up at ${time(1_800_000_000_000)}`);
    expect(firingDeliveryStatus({ state: "no_route" }).tone).toBe("error");
    expect(firingDeliveryStatus({ state: "untracked" }).label).toBe("Not tracked");
    expect(firingDeliveryStatus({ state: "something new" }).label).toBe("Unknown");
  });

  test("the page header says the same thing about the route as the rows", () => {
    expect(watchRouteSummary(closed, app)?.label).toBe("Waiting for deskbot 5…");
    expect(watchRouteSummary({ kind: "stream", open: true }, app)?.label).toBe("deskbot 5 connected");
  });
});

describe("receipts in the shape the wording reads", () => {
  test("a firing's connection delivery names its route: the app's plugin stream, or a webhook", () => {
    expect(connectionDeliveryRoute({ route: "plugin", streamOpen: false, lastConnectedAt: 7 }))
      .toEqual({ kind: "stream", open: false, lastConnectedAt: 7 });
    expect(connectionDeliveryRoute({ route: "plugin", streamOpen: true, lastConnectedAt: null }))
      .toEqual({ kind: "stream", open: true, lastConnectedAt: null });
    expect(connectionDeliveryRoute({ route: "webhook" })).toEqual({ kind: "webhook" });
    expect(connectionDeliveryRoute({ route: "none" })).toBeNull();
    expect(connectionDeliveryRoute(undefined)).toBeNull();
  });

  test("a watch's stream route carries when a session was last connected, which the gateway reports beside it", () => {
    const delivery = { route: { kind: "stream", open: false }, lastConnectedAt: 1_800_000_000_000 };
    expect(watchDeliveryRoute(delivery)).toEqual({ kind: "stream", open: false, lastConnectedAt: 1_800_000_000_000 });
    expect(firingDeliveryStatus({ state: "sending" }, { route: watchDeliveryRoute(delivery), app: "deskbot 5" }).detail)
      .toBe(`No session connected since ${formatPrivacyTimeOfDay(1_800_000_000_000)}. deskbot 5 gets it when a session starts.`);
    // An older gateway sends no time; other routes carry none.
    expect(watchDeliveryRoute({ route: { kind: "stream", open: false } })).toEqual({ kind: "stream", open: false });
    expect(watchDeliveryRoute({ route: { kind: "webhook", host: "hooks.example.com" }, lastConnectedAt: 5 }))
      .toEqual({ kind: "webhook", host: "hooks.example.com" });
    expect(watchDeliveryRoute(null)).toBeNull();
  });

  test("a runtime firing's receipt from the app reads as a delivery record; an older firing has none", () => {
    expect(runtimeFiringDeliveryRecord({
      delivery: { kind: "mcp-event", delivered: 1, received: { state: "handled", receivedAt: 5, askedAt: 9, gaveUpAt: null } },
    })).toEqual({ state: "handled", deliveredAt: 5, handledAt: 9, gaveUpAt: null });
    expect(runtimeFiringDeliveryRecord({ delivery: { kind: "mcp-event", delivered: 1 } })).toBeNull();
    expect(runtimeFiringDeliveryRecord({ delivery: { kind: "none" } })).toBeNull();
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
