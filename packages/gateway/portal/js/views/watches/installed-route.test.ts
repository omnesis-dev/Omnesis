// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// One watch's screen mounted, with its effects and state running, rather than
// as an expanded VNode tree. What is under test here is what only a real mount
// can show: that the screen's two independent reads — what the runtime caught,
// and what the record that authorises its egress actually sent — each settle on
// their own, in any order, and that neither can leave the other waiting.
//
// All fixture data is invented.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../api.js", () => ({
  deleteWatchV2Watch: vi.fn(),
  getWatchV2Watch: vi.fn(),
  getWatchHook: vi.fn(async () => ({ hook: null, askConnections: [] })),
  getStatus: vi.fn(async () => ({ capabilities: {} })),
  listSubscriptionApprovals: vi.fn(async () => ({ approvals: [], nextCursor: null })),
  getWatchInstructions: vi.fn(async () => ({ instructions: "", prefer: null, change: null })),
  decideWatchInstructions: vi.fn(),
  pauseWatchV2Watch: vi.fn(),
  resumeWatchV2Watch: vi.fn(),
  approveSubscriptionApproval: vi.fn(),
  denySubscriptionApproval: vi.fn(),
  getSubscriptionApproval: vi.fn(),
  listPrivacySubscriptionFirings: vi.fn(),
  listWatchV2Firings: vi.fn(),
  purgePrivacySubscription: vi.fn(),
  restampWatchV2Watch: vi.fn(),
  restampWatchV2Watches: vi.fn(),
  revokePrivacySubscription: vi.fn(),
}));

import {
  approveSubscriptionApproval,
  decideWatchInstructions,
  getStatus,
  getSubscriptionApproval,
  getWatchInstructions,
  listSubscriptionApprovals,
  getWatchV2Watch,
  pauseWatchV2Watch,
  resumeWatchV2Watch,
  listPrivacySubscriptionFirings,
  listWatchV2Firings,
  restampWatchV2Watch,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "../../api.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { InstalledWatchRoute } from "./installed.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

const DISCLOSURE = {
  authoredBy: "integration",
  subscriptionId: "subscription-example",
  status: "active",
  integrationName: "Fictional OpenClaw integration",
  revision: 1,
  interpretation: "A supplier says a shipment will be late",
  instruction: "Draft a reply asking for a revised date",
  approval: { status: "approved" },
  expiresAt: 1_800_000_000_000,
  revokedAt: null,
  policyRevision: "policy-revision-example",
  firingCount: 1,
};

const WATCH = {
  id: "watch-shipment-example",
  name: "shipment-delay",
  status: "active",
  request: "tell me when a supplier says a shipment will be late",
  firings: 1,
  addedAt: "2026-05-01T09:00:00.000Z",
  fromSeq: 4210,
  disclosure: DISCLOSURE,
};

const CAUGHT = {
  seq: 41,
  firedAt: "2026-05-04T09:15:00.000Z",
  noticedAt: "2026-05-04T09:15:01.000Z",
  documents: [],
  delivery: { kind: "agent-wake", delivered: 1 },
};

const SENT = {
  id: "sf-41",
  subscriptionId: "subscription-example",
  seq: 41,
  createdAt: 1_777_000_000_000,
  deliveryStatus: "delivered",
};

/** A promise plus the handle that settles it, so a test can choose the order. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

describe("one watch's screen, mounted", () => {
  let host: HTMLElement;
  let doc: Document;
  let win: Window;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getWatchV2Watch).mockResolvedValue({ watch: { dsl: { watch: { name: "shipment-delay" } } } });
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    doc = parsed.document as unknown as Document;
    win = parsed.window as unknown as Window;
    Object.assign(globalThis, { document: doc, window: win });
    host = doc.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  const text = () => (host.textContent ?? "").replace(/\s+/g, " ");

  /**
   * Drain the microtask queue and let preact re-render. A read settles through
   * a `then`/`catch`/`finally` chain, so its loading flag clears a tick after
   * its data lands — flushing once would sample the screen in between.
   */
  async function settle() {
    for (let flush = 0; flush < 5; flush += 1) await act(async () => {});
  }

  async function mount(watch: unknown = WATCH) {
    await act(async () => {
      render(h(InstalledWatchRoute as any, { watch }), host);
    });
    await settle();
  }

  async function openDeliverySettings() {
    const button = [...host.querySelectorAll("button")].find((item) => item.textContent === "Delivery settings")!;
    await act(async () => button.click());
    await settle();
  }

  /**
   * The two reads start together on mount. Each has to be able to settle
   * without the other's start discarding its result — a guard that discarded a
   * read it did not belong to would leave this screen waiting on a response it
   * had already thrown away, for as long as it stayed open.
   */
  test("links to the dedicated technical view while activity stays flat", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    await mount();
    expect(getWatchV2Watch).not.toHaveBeenCalled();
    expect(text()).toContain("Recent matches");
    await openDeliverySettings();
    expect(host.querySelector("a[href*='/debug/watch/']")?.textContent).toBe("Technical definition");
  });

  test("both reads settle whichever order they land in", async () => {
    for (const egressFirst of [true, false]) {
      const caught = deferred<unknown>();
      const sent = deferred<unknown>();
      (listWatchV2Firings as any).mockReturnValue(caught.promise);
      (listPrivacySubscriptionFirings as any).mockReturnValue(sent.promise);

      await mount();
      expect(text()).toContain("Loading firings…");

      const order = egressFirst
        ? [() => sent.resolve({ firings: [SENT] }), () => caught.resolve({ firings: [CAUGHT] })]
        : [() => caught.resolve({ firings: [CAUGHT] }), () => sent.resolve({ firings: [SENT] })];
      for (const step of order) {
        step();
        await settle();
      }

      expect(text(), `egress first: ${egressFirst}`).not.toContain("Loading firings…");
      // One firing, both halves: the runtime's own link and the egress record's.
      expect(host.querySelectorAll(".privacy-subscription-firing-row")).toHaveLength(1);
      const links = [...host.querySelectorAll("a")].map((node) => node.textContent?.trim());
      expect(links).toContain("Technical trace");
      expect(links).toContain("Delivery record");

      await act(() => render(null, host));
    }
  });

  /**
   * A failed read of one half may never be reported as the other half being
   * empty: a short ledger presented as a whole one, with a count that agrees
   * with it, is the one way this screen can lie.
   */
  test("a failed egress read is stated rather than shown as nothing sent", async () => {
    (listWatchV2Firings as any).mockResolvedValue({ firings: [] });
    (listPrivacySubscriptionFirings as any).mockRejectedValue(
      new Error("Firing history is unavailable."),
    );

    await mount();

    expect(text()).toContain("Firing history is unavailable.");
    expect(text()).not.toContain("This watch has not fired.");
  });

  test("a failed runtime read is stated rather than hidden behind what was sent", async () => {
    (listWatchV2Firings as any).mockRejectedValue(new Error("The runtime is not up."));
    (listPrivacySubscriptionFirings as any).mockResolvedValue({ firings: [SENT] });

    await mount();

    expect(text()).toContain("The runtime is not up.");
    // The half that did arrive still renders beside the error.
    expect(host.querySelectorAll(".privacy-subscription-firing-row")).toHaveLength(1);
  });

  /**
   * A wake's instruction names things the agent cannot resolve on its own, and
   * the referents are what resolve them. They belong on the screen that says
   * what this watch discloses — the operator approved a wake at *these* things,
   * and the instruction alone does not say which.
   */
  test("shows the referents a wake hands over, where it says what it discloses", async () => {
    (listWatchV2Firings as any).mockResolvedValue({ firings: [] });
    (listPrivacySubscriptionFirings as any).mockResolvedValue({ firings: [] });

    await mount({
      ...WATCH,
      dsl: {
        watch: {
          name: "shipment-delay",
          delivery: {
            kind: "agent-wake",
            integration: "openclaw",
            instruction: "Draft a reply asking for a revised date",
            bindings: { conversation: "thread-8821" },
          },
        },
      },
    });

    await openDeliverySettings();
    expect(text()).toContain("What it learns");
    expect(text()).toContain("conversation");
    expect(text()).toContain("thread-8821");
  });

  /**
   * A watch that wakes nobody has no second read to make, and must not wait on
   * one that never starts.
   */
  test("a watch with no record settles on the runtime read alone", async () => {
    (listWatchV2Firings as any).mockResolvedValue({ firings: [CAUGHT] });

    await mount({ ...WATCH, disclosure: null });

    expect(listPrivacySubscriptionFirings).not.toHaveBeenCalled();
    expect(text()).not.toContain("Loading firings…");
    expect(host.querySelectorAll(".privacy-subscription-firing-row")).toHaveLength(1);
  });

  test("lets the operator re-stamp and resume a drifted watch from its warning banner", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    const driftedWatch = {
      ...WATCH,
      disclosure: null,
      status: "paused",
      stoppedCause: "drifted",
      note: "the ontology it reads has changed: re-stamp it to accept the surface it now reads",
      drift: {
        reason: "surface-moved",
        validates: true,
        diagnostics: [],
        changedEntries: [
          {
            kind: "source",
            target: "mail:example",
            change: "changed",
            label: "Source profile mail:example",
          },
        ],
      },
    };
    vi.mocked(restampWatchV2Watch).mockResolvedValue({
      fingerprint: "new-fingerprint",
      resumed: true,
      watch: {
        ...driftedWatch,
        status: "active",
        stoppedCause: null,
        note: null,
        drift: null,
        dsl: { watch: { name: "shipment-delay", ontology_fingerprint: "new-fingerprint" } },
      },
    });

    await mount(driftedWatch);

    expect(text()).toContain("Changed on this watch's surface:");
    expect(text()).toContain("Source profile mail:example");
    const button = [...host.querySelectorAll("button")].find(
      (node) => node.textContent?.trim() === "Accept & resume",
    ) as HTMLButtonElement | undefined;
    expect(button).toBeDefined();

    await act(async () => {
      button!.click();
    });
    await settle();

    expect(restampWatchV2Watch).toHaveBeenCalledWith(WATCH.id);
    expect(text()).toContain("Re-stamped and resumed against the current ontology.");
    expect(text()).not.toContain("Accept & resume");
    await openDeliverySettings();
    expect(host.querySelector("a[href*='/debug/watch/']")).not.toBeNull();
  });

  test("surfaces validation diagnostics inline when re-stamping is refused", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    const driftedWatch = {
      ...WATCH,
      disclosure: null,
      status: "paused",
      stoppedCause: "drifted",
      note: "the ontology it reads has changed: re-stamp it to accept the surface it now reads",
      drift: {
        reason: "surface-moved",
        validates: true,
        diagnostics: [],
        changedEntries: null,
      },
    };
    const refusal = Object.assign(new Error("POST /admin/watch/watches/x/restamp → 400"), {
      status: 400,
      serverMessage: "watch does not validate against this install's ontology",
      diagnostics: [
        { code: "UNKNOWN_SOURCE", message: "source 'mail:removed' is not declared" },
      ],
    });
    vi.mocked(restampWatchV2Watch).mockRejectedValue(refusal);

    await mount(driftedWatch);

    const button = [...host.querySelectorAll("button")].find(
      (node) => node.textContent?.trim() === "Accept & resume",
    ) as HTMLButtonElement | undefined;
    expect(button).toBeDefined();

    await act(async () => {
      button!.click();
    });
    await settle();

    expect(text()).toContain("watch does not validate against this install's ontology");
    expect(text()).toContain("UNKNOWN_SOURCE");
    expect(text()).toContain("source 'mail:removed' is not declared");
    expect(host.querySelector(".privacy-banner.warning")).not.toBeNull();
  });

  test("does not offer re-stamp for a watch held by the operator", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    await mount({
      ...WATCH,
      disclosure: null,
      status: "paused",
      stoppedCause: "held",
      note: "held by an operator",
      drift: null,
    });

    expect(text()).toContain("Paused: held by an operator");
    const buttons = [...host.querySelectorAll("button")].map((node) => node.textContent?.trim());
    expect(buttons).not.toContain("Accept & resume");
    expect(buttons).not.toContain("Re-stamp");
  });
  test("Activity prioritizes matched evidence once and keeps forecast, disclosure and management in settings", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [{ ...CAUGHT, delivery: undefined, documents: [{ id: "doc-release", title: "Fictional release update", sourceId: "files:example" }] }] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    await mount({ ...WATCH, delivery: { route: { kind: "stream", open: true }, firings: [], firingEstimate: { perDay: 14, basis: "firings", samples: [] } } });
    expect(host.querySelector("h1")?.textContent).toBe(WATCH.request);
    expect(text().split(WATCH.request)).toHaveLength(2);
    expect(text()).toContain("Recent matches");
    expect(text()).toContain("Fictional release update");
    expect(text()).toContain("App connected");
    expect(text()).toContain("Delivery not confirmed");
    expect(text()).toContain("No delivery receipt was found for this match.");
    const recovery = host.querySelector(".watch-match-links button") as HTMLButtonElement;
    expect(recovery.textContent).toBe("Check delivery settings");
    expect(text()).not.toContain("seq 41");
    expect(host.querySelector("table")).toBeNull();
    expect(host.querySelector("details")).toBeNull();
    expect(text()).not.toContain("How often");
    expect(text()).not.toContain("What it learns");
    // Managing the watch is in the header on every tab, behind one menu.
    expect(host.querySelector("[aria-label='More actions for this watch']")).not.toBeNull();
    await act(() => recovery.click());
    expect(text()).toContain("How often");
    expect(text()).toContain("About 14 a day");
    expect(text()).toContain("What it learns");
    expect(text()).toContain(DISCLOSURE.instruction);
    // The watch's added time is an ISO string on the wire and reads as a date.
    const added = [...host.querySelectorAll(".watch-setting-row")].find((row) => row.querySelector(".watch-setting-label")?.textContent === "Added");
    expect(added?.querySelector(".watch-setting-value")?.textContent).toBe(new Date(Date.parse(WATCH.addedAt)).toLocaleString());
    expect(text()).not.toContain("Manage watch");
    expect([...host.querySelectorAll("button")].some((button) => button.textContent === "Remove watch")).toBe(false);
    expect(host.querySelector("[aria-label='More actions for this watch']")).not.toBeNull();
    expect(host.querySelector("details")).toBeNull();
  });

  test("the match uses its recorded delivery outcome rather than the route's current connectivity", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [CAUGHT] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [SENT] });
    await mount({ ...WATCH, delivery: { route: { kind: "stream", open: false }, firings: [{ firingId: SENT.id, state: "handled", handledAt: 1_777_000_060_000 } ] } });
    const row = host.querySelector(".watch-match-row");
    expect(text()).toContain("Waiting for app");
    expect(row?.textContent).toContain("Handled");
    expect(row?.textContent).not.toContain("Delivery not confirmed");
    expect(row?.querySelector(".watch-match-delivery-help")).toBeNull();
    expect(row?.querySelector(".watch-match-links button")).toBeNull();
    expect(row?.querySelector('a[href*="/firings/"]')?.textContent).toBe("Delivery record");
  });

  test("the owner pauses and resumes from the header, and the page shows what the gateway answered", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    vi.mocked(pauseWatchV2Watch).mockResolvedValue({ watch: { ...WATCH, pausedBy: "owner", status: "paused" } });
    vi.mocked(resumeWatchV2Watch).mockResolvedValue({ watch: { ...WATCH, pausedBy: null, status: "active" } });
    vi.mocked(getStatus).mockResolvedValueOnce({ capabilities: { watchOwnerPause: { min: 1, max: 1 } } });
    await mount({ ...WATCH, pausedBy: null });
    const pause = () => host.querySelector(".watch-pause-button") as HTMLButtonElement;
    expect(pause().textContent?.trim()).toBe("Pause");
    await act(async () => pause().click());
    await settle();
    expect(pauseWatchV2Watch).toHaveBeenCalledWith(WATCH.id);
    expect(host.querySelector(".watch-detail-status")?.textContent).toContain("Paused");
    expect(pause().textContent?.trim()).toBe("Resume");
    await act(async () => pause().click());
    await settle();
    expect(resumeWatchV2Watch).toHaveBeenCalledWith(WATCH.id);
    expect(host.querySelector(".watch-detail-status")?.textContent).toContain("Active");
  });

  test("a gateway that does not offer owner pause shows no Pause control", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    // `pausedBy` alone is not the capability; `/status` is.
    await mount({ ...WATCH, pausedBy: null });
    expect(host.querySelector(".watch-pause-button")).toBeNull();
  });

  test("a pause route that answers 404 takes the control away instead of showing an error", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    vi.mocked(getStatus).mockResolvedValueOnce({ capabilities: { watchOwnerPause: { min: 1, max: 1 } } });
    vi.mocked(pauseWatchV2Watch).mockRejectedValueOnce(Object.assign(new Error("POST → 404"), { status: 404 }));
    await mount({ ...WATCH, pausedBy: null });
    await act(async () => (host.querySelector(".watch-pause-button") as HTMLButtonElement).click());
    await settle();
    expect(host.querySelector(".watch-pause-button")).toBeNull();
    expect(text()).not.toContain("404");
  });

  test("a watch awaiting approval says the passkey comes next, and approving announces it", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    vi.mocked(listSubscriptionApprovals).mockResolvedValueOnce({ approvals: [], nextCursor: null, stepUpRequired: true });
    const approved = { id: "approval-1", subscriptionId: DISCLOSURE.subscriptionId, status: "approved", revision: 1 };
    vi.mocked(approveSubscriptionApproval).mockResolvedValueOnce({ approval: approved });
    vi.mocked(getSubscriptionApproval).mockResolvedValue({ approval: approved });
    vi.mocked(getWatchV2Watch).mockResolvedValue({ watch: WATCH });
    await mount({ ...WATCH, disclosure: { ...DISCLOSURE, status: "pending_approval", approval: { id: "approval-1", status: "pending" } } });
    const approve = [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Approve with passkey");
    expect(approve).toBeTruthy();
    await act(async () => approve!.click());
    await settle();
    expect(approveSubscriptionApproval).toHaveBeenCalledWith("approval-1", undefined, { stepUpAnnounced: true });
  });

  test("an older gateway that does not say approving needs a passkey keeps the plain button", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    await mount({ ...WATCH, disclosure: { ...DISCLOSURE, status: "pending_approval", approval: { id: "approval-1", status: "pending" } } });
    const labels = [...host.querySelectorAll("button")].map((node) => node.textContent?.trim());
    expect(labels).toContain("Approve watch");
    expect(labels).not.toContain("Approve with passkey");
  });

  test("an instruction change is decided from the top of the page and the watch is read again", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    const change = { id: "change-1", requestedAt: 1_777_000_000_000, instructions: "Draft a reply and wait.", prefer: null };
    vi.mocked(getWatchInstructions).mockResolvedValue({ instructions: "Post a summary.", prefer: null, change });
    vi.mocked(decideWatchInstructions).mockResolvedValue({ instructions: "Draft a reply and wait.", prefer: null, change: null });
    vi.mocked(getWatchV2Watch).mockResolvedValue({ watch: WATCH });
    await mount({ ...WATCH, instructionsChange: { id: "change-1", requestedAt: "2026-05-01T10:00:00.000Z" } });
    // Shown on the activity tab, without opening Delivery settings.
    expect(text()).toContain("wants to change what happens when this watch fires");
    const approve = [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Approve change")!;
    await act(async () => approve.click());
    await settle();
    expect(decideWatchInstructions).toHaveBeenCalledWith(WATCH.id, "change-1", "approve");
    expect(text()).not.toContain("wants to change what happens");
    expect(getWatchV2Watch).toHaveBeenCalledWith(WATCH.id);
  });
});
