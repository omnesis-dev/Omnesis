// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// What the Audit page's Watches tab says about agent watch activity. All
// fixture data is invented.

import { describe, expect, test } from "vitest";

// @ts-expect-error — portal is plain JS without sibling declarations.
import { watchActivityDisplay } from "./watches.js";

const connection = {
  grantId: "grant-1",
  externalAgent: { displayName: "Assistant", narrativeName: "Assistant", clientName: null },
};

describe("an agent's watch call", () => {
  test("reads as what the agent did, with a chip only when it did not work", () => {
    expect(
      watchActivityDisplay({ kind: "call", connection, method: "create_watch", outcome: "ok" }),
    ).toEqual({ sentence: "Assistant created a watch", chip: null, detail: null, link: null });
    expect(
      watchActivityDisplay({ kind: "call", connection, method: "events/subscribe", outcome: "refused" }),
    ).toMatchObject({ sentence: "Assistant tried to register a webhook", chip: { label: "Refused" } });
    expect(
      watchActivityDisplay({ kind: "call", connection, method: "events/new_method", outcome: "ok" }).sentence,
    ).toBe("Assistant called events/new_method");
    expect(
      watchActivityDisplay({ kind: "call", connection, method: `sha256:${"a".repeat(64)}`, outcome: "ok" })
        .sentence,
    ).toBe("Assistant made a watch call");
  });
});

describe("a webhook Omnesis sent", () => {
  const base = { kind: "delivery", connection, deliveryKind: "event", webhookHost: "hooks.example.com", attempts: 1 };

  test("says it was delivered, and how many tries it took when more than one", () => {
    expect(watchActivityDisplay({ ...base, status: "delivered" })).toEqual({
      sentence: "Omnesis told Assistant a watch fired",
      chip: { label: "Delivered", tone: "released" },
      detail: "to hooks.example.com",
      link: null,
    });
    expect(watchActivityDisplay({ ...base, status: "delivered", attempts: 3 }).detail).toBe(
      "to hooks.example.com · after 3 attempts",
    );
  });

  test("names a failure, a retry in progress and an ended webhook", () => {
    expect(watchActivityDisplay({ ...base, status: "abandoned", lastError: "HTTP 500" })).toMatchObject({
      chip: { label: "Not delivered" },
      detail: "to hooks.example.com · HTTP 500",
    });
    expect(watchActivityDisplay({ ...base, status: "pending", lastError: "timeout" })).toMatchObject({
      chip: { label: "Sending" },
      detail: "to hooks.example.com · last try: timeout",
    });
    expect(watchActivityDisplay({ ...base, deliveryKind: "terminated", status: "delivered" }).sentence).toBe(
      "Omnesis told Assistant its webhook ended",
    );
  });
});

describe("what a call or firing was about", () => {
  const watch = { watchId: "w1", condition: "A fictional parcel ships.", label: "Parcel" };

  test("names the watch, the webhook's scope and host, and links to the watch", () => {
    expect(
      watchActivityDisplay({ kind: "call", connection, method: "create_watch", outcome: "ok", subject: { watchId: "w1" }, watch }),
    ).toMatchObject({
      sentence: "Assistant created a watch: “Parcel”",
      link: { href: "/portal/watches/w1", label: "Open watch" },
    });
    expect(
      watchActivityDisplay({
        kind: "call",
        connection,
        method: "events/subscribe",
        outcome: "ok",
        subject: { webhookId: "sub", allWatches: true },
        watch: null,
        webhookHost: "hooks.example.com",
      }),
    ).toMatchObject({
      sentence: "Assistant registered a webhook for all its watches",
      detail: "Webhook on hooks.example.com",
    });
    expect(
      watchActivityDisplay({ kind: "call", connection, method: "update_watch", outcome: "ok", subject: { watchId: "w1", paused: true }, watch }).sentence,
    ).toBe("Assistant paused “Parcel”");
    expect(
      watchActivityDisplay({ kind: "call", connection, method: "create_watch", outcome: "ok", subject: { compiling: true }, watch: null }).sentence,
    ).toBe("Assistant asked for a watch, which was still compiling");
    expect(
      watchActivityDisplay({ kind: "call", connection, method: "get_watch", outcome: "ok", subject: { watchId: "gone" }, watch: null }).detail,
    ).toBe("That watch no longer exists.");
  });

  test("names the watch that fired and links to the firing", () => {
    expect(
      watchActivityDisplay({
        kind: "delivery",
        connection,
        deliveryKind: "event",
        status: "delivered",
        attempts: 1,
        webhookHost: "hooks.example.com",
        watch,
        subscriptionId: "sub_1",
        firingId: "sf_1",
      }),
    ).toMatchObject({
      sentence: "Omnesis told Assistant that “Parcel” fired",
      link: { href: "/portal/watches/sub_1/firings/sf_1", label: "Open firing" },
    });
  });
});

describe("a firing with no route", () => {
  test("says nothing was sent and why", () => {
    expect(
      watchActivityDisplay({ kind: "unsent", connection, watchId: "w1", firingId: "f1" }),
    ).toMatchObject({
      sentence: "A watch fired, but nothing could reach Assistant",
      chip: { label: "Not sent" },
    });
  });
});

describe("a firing the agent's session collects", () => {
  const base = {
    kind: "delivery",
    channel: "stream",
    deliveryKind: "event",
    connection,
    webhookHost: null,
    attempts: 0,
    subscriptionId: "sub_1",
    firingId: "sf_1",
    watch: { watchId: "w1", condition: "A parcel ships", label: "Parcel" },
  };

  test("is delivered once the session took it, never a missing webhook", () => {
    expect(watchActivityDisplay({ ...base, status: "delivered", attempts: 1 })).toEqual({
      sentence: "Omnesis told Assistant that “Parcel” fired",
      chip: { label: "Delivered", tone: "released" },
      detail: "to its session",
      link: { href: "/portal/watches/sub_1/firings/sf_1", label: "Open firing" },
    });
    expect(watchActivityDisplay({ ...base, status: "pending" }).chip).toEqual({ label: "Waiting", tone: "waiting" });
  });
});

describe("the owner's decision on an instruction change", () => {
  test("says what the owner decided and links the watch", () => {
    const watch = { watchId: "w1", condition: "A parcel ships", label: "Parcel" };
    expect(
      watchActivityDisplay({ kind: "decision", decision: "instructions_approved", connection, watchId: "w1", watch }),
    ).toEqual({
      sentence: "You approved new instructions for “Parcel”, which Assistant asked to change",
      chip: null,
      detail: null,
      link: { href: "/portal/watches/w1", label: "Open watch" },
    });
    expect(
      watchActivityDisplay({ kind: "decision", decision: "instructions_kept", connection, watchId: "w1", watch: null }).sentence,
    ).toBe("You kept the current instructions for a watch, which Assistant asked to change");
  });
});

describe("what became of a firing", () => {
  test("an agent asking about it is handled, and links the firing", () => {
    expect(
      watchActivityDisplay({
        kind: "outcome",
        outcome: "handled",
        reason: null,
        connection,
        watchId: "w1",
        firingId: "sf_1",
        subscriptionId: "sub_1",
        watch: { watchId: "w1", condition: "A parcel ships", label: "Parcel" },
      }),
    ).toMatchObject({
      sentence: "Assistant asked Omnesis about “Parcel” firing",
      chip: { label: "Handled" },
      link: { href: "/portal/watches/sub_1/firings/sf_1" },
    });
  });

  test("the owner being told says why", () => {
    expect(
      watchActivityDisplay({
        kind: "outcome",
        outcome: "followed_up",
        reason: "unhandled",
        connection,
        watchId: "w1",
        firingId: "sf_1",
        subscriptionId: null,
        watch: null,
      }),
    ).toMatchObject({
      sentence: "Omnesis told you no agent handled a firing",
      chip: { label: "Not handled" },
      detail: "No agent asked about it within 30 minutes.",
      link: null,
    });
  });
});
