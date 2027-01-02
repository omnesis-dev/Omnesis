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
import { SUBSCRIPTION_APPROVAL } from "./approval-fixture.js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const signals = vi.hoisted(() => ({ emit: (_topic: string | null) => {} }));
vi.mock("../../lib/portal-signals.js", async (importOriginal) =>
  (await import("../../lib/portal-signals-fake.js")).mockPortalSignals(await importOriginal(), signals));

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
  restampWatchV2Watch: vi.fn(),
  restampWatchV2Watches: vi.fn(),
  listWatchAgentActivity: vi.fn(async () => ({ items: [], nextCursor: null })),
}));
vi.mock("../../lib/router.js", () => ({ navigate: vi.fn(), replaceRoute: vi.fn() }));
vi.mock("../watch-debug.js", () => ({
  WatchTechnicalView: ({ watchId, seq }: { watchId: string; seq: number | null }) =>
    h("div", { class: "stub-technical", "data-watch-id": watchId, "data-seq": String(seq) }),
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
// @ts-expect-error — portal is plain JS without sibling declarations.
import { navigate } from "../../lib/router.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { setSourceMeta } from "../../lib/format.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { formatPrivacyTimeOfDay } from "../shared/privacy-vocabulary.js";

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

  async function mount(watch: unknown = WATCH, tab = "activity", seq: number | null = null) {
    await act(async () => {
      render(h(InstalledWatchRoute as any, { watch, tab, seq }), host);
    });
    await settle();
  }

  async function openDeliverySettings(watch: unknown = WATCH) {
    await mount(watch, "delivery");
  }

  test("recent examples use the account icon and tolerate samples from older gateways", async () => {
    setSourceMeta({ "example:team": { icon: "/team.png", label: "Team" } });
    try {
      const samples = [
        { seq: 1, docId: "one", title: "Dispatch", sourceId: "example:team" },
        { seq: 2, docId: "two", title: "Earlier dispatch" },
      ];
      const firingEstimate = { perDay: 14, basis: "firings", samples };
      await mount({ ...WATCH, delivery: { route: { kind: "stream", open: true }, firings: [], firingEstimate } }, "instructions");
      const links = host.querySelectorAll(".watch-replay-samples .doc-chip");
      expect(links[0]?.querySelector("img")?.getAttribute("src")).toBe("/team.png");
      expect(links[0]?.getAttribute("title")).toBe("Dispatch · Team");
      expect(links[1]?.getAttribute("href")).toBe("/portal/doc/two");
      expect(links[1]?.querySelector("img")).toBeNull();
    } finally {
      setSourceMeta({});
    }
  });

  /**
   * The two reads start together on mount. Each has to be able to settle
   * without the other's start discarding its result — a guard that discarded a
   * read it did not belong to would leave this screen waiting on a response it
   * had already thrown away, for as long as it stayed open.
   */
  test("four tabs, each its own address, under breadcrumbs that lead back to Watches", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    await mount();
    expect(getWatchV2Watch).not.toHaveBeenCalled();
    expect(text()).toContain("Recent matches");
    const crumbs = [...host.querySelectorAll(".watch-breadcrumbs li")].map((node) => node.textContent?.trim());
    expect(crumbs).toEqual(["Watches", WATCH.request]);
    expect(host.querySelector(".watch-breadcrumbs a")?.getAttribute("href")).toBe("/portal/watches");
    expect(host.querySelector(".watch-breadcrumbs [aria-current='page']")?.textContent).toBe(WATCH.request);
    const tabs = [...host.querySelectorAll(".config-tabs button, .config-tabs a")].map((node) => node.textContent?.trim());
    expect(tabs).toEqual(["Activity", "Instructions & approvals", "Delivery", "Technical"]);
    const technical = [...host.querySelectorAll(".config-tabs button, .config-tabs a")].find((node) => node.textContent?.trim() === "Technical") as HTMLElement;
    await act(async () => technical.click());
    expect(navigate).toHaveBeenCalledWith("/portal/watches/watch-shipment-example/technical");
    // The header links to Audit, narrowed to this watch.
    expect(host.querySelector("a[href='/portal/audit/watches?watch=watch-shipment-example']")?.textContent).toBe("See in Audit");
  });

  test("the Technical tab draws the watch's graph, at the journal event the address names", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    await mount(WATCH, "technical", -3);
    for (let flush = 0; flush < 5; flush += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const stub = host.querySelector(".stub-technical");
    expect(stub?.getAttribute("data-watch-id")).toBe(WATCH.id);
    expect(stub?.getAttribute("data-seq")).toBe("-3");
    expect(text()).not.toContain("Recent matches");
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
      // One firing, both halves, and one link: the firing's own page.
      expect(host.querySelectorAll(".privacy-subscription-firing-row")).toHaveLength(1);
      expect(host.querySelector(".watch-match-open")?.getAttribute("href"))
        .toBe("/portal/watches/watch-shipment-example/firings/sf-41?record=subscription-example");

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

    await openDeliverySettings({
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

  test("explains a change to what a watch reads and resumes it from the banner, its only Resume", async () => {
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
            target: "example-calendar",
            change: "changed",
            name: "Example Calendar",
            added: ["attachment"],
            label: "Example Calendar now also includes: attachment.",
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

    vi.mocked(getStatus).mockResolvedValueOnce({
      capabilities: { watchOwnerPause: { min: 1, max: 1 } },
    } as never);

    await mount(driftedWatch);

    expect(text()).toContain("Omnesis was updated and this watch needs your OK to continue.");
    expect(text()).toContain(
      "Example Calendar now also includes: Attachment. If you resume, this watch checks those too.",
    );
    expect(text()).not.toMatch(/ontology|re-stamp|surface/i);
    const buttons = [...host.querySelectorAll("button")].filter(
      (node) => node.textContent?.trim() === "Resume",
    );
    expect(buttons).toHaveLength(1);
    const button = buttons[0] as HTMLButtonElement | undefined;

    await act(async () => {
      button!.click();
    });
    await settle();

    expect(restampWatchV2Watch).toHaveBeenCalledWith(WATCH.id);
    expect(text()).toContain("Resumed. It continues as before.");
    expect(text()).not.toContain("needs your OK");
  });

  test("surfaces validation diagnostics inline when resuming is refused", async () => {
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
      (node) => node.textContent?.trim() === "Resume",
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

  test("heads the page and the breadcrumb with the watch's short name, the request beneath", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    await mount({ ...WATCH, dsl: { watch: { delivery: { kind: "omnesis-notify", label: "Late shipments" } } } });
    expect(host.querySelector("h1")?.textContent).toBe("Late shipments");
    expect(host.querySelector(".watch-detail-request")?.textContent).toBe(WATCH.request);
    expect(host.querySelector(".watch-breadcrumbs")?.textContent).toContain("Late shipments");
    expect(host.querySelector(".watch-breadcrumbs")?.textContent).not.toContain(WATCH.request);
  });

  test("does not ask for an OK on a watch held for another reason", async () => {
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
    expect(buttons).not.toContain("Resume");
    expect(buttons).not.toContain("Check again");
  });
  test("Activity prioritizes matched evidence once and keeps forecast, disclosure and management in settings", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [{ ...CAUGHT, delivery: undefined, documents: [{ id: "doc-release", title: "Fictional release update", sourceId: "files:example" }] }] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    await mount({ ...WATCH, delivery: { route: { kind: "stream", open: true }, firings: [], firingEstimate: { perDay: 14, basis: "firings", samples: [] } } });
    expect(host.querySelector("h1")?.textContent).toBe(WATCH.request);
    // Once on the page itself; the breadcrumb that also names it is navigation.
    const crumbs = host.querySelector(".watch-breadcrumbs")?.textContent ?? "";
    expect((host.textContent ?? "").replace(crumbs, "").split(WATCH.request)).toHaveLength(2);
    expect(text()).toContain("Recent matches");
    expect(text()).toContain("Fictional release update");
    expect(text()).toContain("Fictional OpenClaw integration connected");
    expect(text()).toContain("Delivery not confirmed");
    expect(text()).toContain("No delivery receipt was found for this match.");
    const recovery = host.querySelector(".watch-match-row button") as HTMLButtonElement;
    expect(recovery.textContent).toBe("Check delivery settings");
    expect(text()).not.toContain("seq 41");
    expect(host.querySelector("table")).toBeNull();
    expect(host.querySelector("details")).toBeNull();
    expect(text()).not.toContain("How often");
    expect(text()).not.toContain("What it learns");
    // Managing the watch is in the header on every tab, behind one menu.
    expect(host.querySelector("[aria-label='More actions for this watch']")).not.toBeNull();
    await act(() => recovery.click());
    expect(navigate).toHaveBeenCalledWith("/portal/watches/watch-shipment-example/delivery");
    const estimated = { ...WATCH, delivery: { route: { kind: "stream", open: true }, firings: [], firingEstimate: { perDay: 14, basis: "firings", samples: [] } } };
    await openDeliverySettings(estimated);
    // Delivery says where firings go and what the agent learns; how often the
    // watch fires is about the watch, on Instructions & approvals.
    expect(text()).not.toContain("How often");
    expect(text()).not.toContain("Your own address");
    expect(text()).toContain("What it learns");
    expect(text()).toContain("a firing waits until it reconnects");
    await mount(estimated, "instructions");
    expect(text()).toContain("How often");
    expect(text()).toContain("About 14 a day");
    // The watch's added time is an ISO string on the wire and reads as an age in the header.
    expect(host.querySelector(".watch-detail-meta")?.textContent).toContain("Added");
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
    // The header says where firings go now, in the same words as a waiting row.
    expect(host.querySelector(".watch-detail-meta")?.textContent).toContain("Waiting for Fictional OpenClaw integration");
    expect(row?.textContent).toContain("Fictional OpenClaw integration asked Omnesis about it");
    expect(row?.textContent).not.toContain("Delivery not confirmed");
    expect(row?.querySelector(".watch-match-delivery-help")).toBeNull();
    expect(row?.querySelector("button")).toBeNull();
    expect(row?.classList.contains("is-link")).toBe(true);
    expect(row?.querySelector(".watch-match-open")?.getAttribute("href")).toBe("/portal/watches/watch-shipment-example/firings/sf-41?record=subscription-example");
    expect(row?.querySelector(".privacy-row-chevron")).not.toBeNull();
  });

  test("a match still waiting for the app says, on its row, since when no session was connected", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [CAUGHT] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [SENT] });
    const lastConnectedAt = 1_777_000_030_000;
    await mount({
      ...WATCH,
      delivery: { route: { kind: "stream", open: false }, lastConnectedAt, firings: [{ firingId: SENT.id, state: "sending" }] },
    });
    const row = host.querySelector(".watch-match-row");
    expect(row?.textContent).toContain("Waiting for Fictional OpenClaw integration");
    expect(row?.querySelector(".watch-match-delivery-help")?.textContent)
      .toBe(`No session connected since ${formatPrivacyTimeOfDay(lastConnectedAt)}. Fictional OpenClaw integration gets it when a session starts.`);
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
    vi.mocked(getSubscriptionApproval).mockResolvedValueOnce({ approval: { ...SUBSCRIPTION_APPROVAL, id: "approval-1" } }).mockResolvedValue({ approval: approved });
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
    vi.mocked(getSubscriptionApproval).mockResolvedValueOnce({ approval: { ...SUBSCRIPTION_APPROVAL, id: "approval-1" } });
    await mount({ ...WATCH, disclosure: { ...DISCLOSURE, status: "pending_approval", approval: { id: "approval-1", status: "pending" } } });
    const labels = [...host.querySelectorAll("button")].map((node) => node.textContent?.trim());
    expect(labels).toContain("Approve watch");
    expect(labels).not.toContain("Approve with passkey");
  });

  test("a watch deep link shows the Claude destination and confirms it with the watch", async () => {
    const deliverTo = { kind: "claude_task", watchId: WATCH.id, triggerId: "trig_example01", awaitingOwner: true };
    const approval = { ...SUBSCRIPTION_APPROVAL, deliverTo };
    vi.mocked(getSubscriptionApproval).mockResolvedValueOnce({ approval });
    vi.mocked(approveSubscriptionApproval).mockResolvedValueOnce({ approval: { ...approval, status: "approved", deliverTo: { ...deliverTo, awaitingOwner: false } } });
    await mount({ ...WATCH, disclosure: { ...DISCLOSURE, status: "pending_approval", approval } });
    expect(text()).toContain(deliverTo.triggerId);
    expect(host.querySelector(".watch-pause-button")).toBeNull();
    const approve = [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Approve watch and task");
    expect(approve).toBeTruthy();
    await act(async () => approve!.click());
    await settle();
    expect(approveSubscriptionApproval).toHaveBeenCalledWith(approval.id, {}, { stepUpAnnounced: false });
  });

  test("a decision made on another surface removes both buttons without a reload", async () => {
    const approval = { ...SUBSCRIPTION_APPROVAL, deliverTo: { kind: "claude_task", watchId: WATCH.id, triggerId: "trig_example02", awaitingOwner: true } };
    vi.mocked(getSubscriptionApproval).mockResolvedValue({ approval });
    await mount({ ...WATCH, disclosure: { ...DISCLOSURE, status: "pending_approval", approval } });
    expect(host.querySelector(".privacy-approval-actions")).not.toBeNull();
    vi.mocked(getSubscriptionApproval).mockResolvedValue({ approval: { ...approval, status: "denied", resolvedBy: "hook" } });
    signals.emit("watches");
    await settle();
    expect(host.querySelector(".privacy-approval-actions")).toBeNull();
    expect(text()).toContain("Declined by your approval service");
    expect(host.querySelector(".watch-approval-destination")?.textContent).toContain("task (inactive)");
    expect(text()).not.toContain("Not confirmed yet");
  });

  test("tries a watch request that did not load again", async () => {
    vi.mocked(getSubscriptionApproval).mockRejectedValue(new Error("offline"));
    await mount({ ...WATCH, disclosure: { ...DISCLOSURE, status: "pending_approval", approval: SUBSCRIPTION_APPROVAL } });
    expect(host.querySelector(".privacy-approval-actions")).toBeNull();
    vi.mocked(getSubscriptionApproval).mockResolvedValue({ approval: SUBSCRIPTION_APPROVAL });
    await act(async () => { host.querySelector<HTMLButtonElement>(".portal-load-failure button")!.click(); });
    await settle();
    expect(host.querySelector(".privacy-approval-actions")).not.toBeNull();
  });

  test("delivery can be confirmed separately after the watch is approved", async () => {
    const deliverTo = { kind: "claude_task", watchId: WATCH.id, triggerId: "trig_example02", awaitingOwner: true };
    const approval = { ...SUBSCRIPTION_APPROVAL, deliverTo };
    vi.mocked(getSubscriptionApproval).mockResolvedValue({ approval });
    await mount({ ...WATCH, disclosure: { ...DISCLOSURE, status: "pending_approval", approval } });
    const approved = { ...approval, status: "approved", resolvedBy: "hook" };
    vi.mocked(getSubscriptionApproval).mockResolvedValue({ approval: approved });
    signals.emit("watches");
    await settle();
    const link = ".watch-approval-destination a";
    expect(host.querySelector(link)?.getAttribute("href")).toBe(`/portal/watches/${WATCH.id}/delivery`);
    // A client-side tab switch retains the pending disclosure. Let the
    // browser open the link so the watch is read again.
    const click = doc.createEvent("Event");
    click.initEvent("click", true, true);
    host.querySelector(link)!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(text()).toContain("Not confirmed yet");
    vi.mocked(getSubscriptionApproval).mockResolvedValue({ approval: { ...approved, deliverTo: { ...deliverTo, awaitingOwner: false } } });
    signals.emit("watches");
    await settle();
    expect(host.querySelector(link)).toBeNull();
    expect(host.querySelector(".watch-approval-destination")?.textContent).toContain("Confirmed.");
  });

  test("a standalone task opens Delivery and clears when another surface decides", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(getWatchV2Watch).mockResolvedValue({ watch: WATCH });
    await mount({ ...WATCH, awaitingTaskConfirmation: true });
    const review = host.querySelector<HTMLButtonElement>(".access-pending button")!;
    expect(review.textContent?.trim()).toBe("Review delivery");
    await act(async () => review.click());
    expect(navigate).toHaveBeenCalledWith(`/portal/watches/${WATCH.id}/delivery`);
    signals.emit("watches");
    await settle();
    expect(text()).not.toContain("Review delivery");
  });

  test("a newly requested instruction change appears while the watch is open", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    vi.mocked(getWatchInstructions).mockResolvedValue({ instructions: "Summarize.", change: null });
    await mount();
    const change = { id: "new", requestedAt: 1_777_000_000_000, instructions: "Draft the update." };
    vi.mocked(getWatchInstructions).mockResolvedValue({ instructions: "Summarize.", change });
    signals.emit("watches");
    await settle();
    expect(text()).toContain(change.instructions);
    vi.mocked(getWatchInstructions).mockResolvedValue({ instructions: "Summarize.", change: null });
    signals.emit(null);
    await settle();
    expect(text()).not.toContain(change.instructions);
    expect(text()).toContain("This change was already decided.");
  });

  test("says when the change being read was replaced, and tries again what did not load", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    vi.mocked(getWatchInstructions).mockRejectedValue(new Error("offline"));
    await mount();
    const first = { id: "first", requestedAt: 1_777_000_000_000, instructions: "Draft the update." };
    vi.mocked(getWatchInstructions).mockResolvedValue({ instructions: "Summarize.", change: first });
    await act(async () => { host.querySelector<HTMLButtonElement>(".portal-load-failure button")!.click(); });
    await settle();
    expect(host.querySelector(".portal-load-failure")).toBeNull();
    expect(text()).toContain(first.instructions);
    expect(text()).not.toContain("The agent asked for another change since.");
    vi.mocked(getWatchInstructions).mockResolvedValue({
      instructions: "Summarize.", change: { ...first, id: "second", instructions: "Send the update." },
    });
    signals.emit("watches");
    await settle();
    expect(text()).toContain("Send the update.");
    expect(text()).toContain("The agent asked for another change since.");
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
    expect(decideWatchInstructions).toHaveBeenCalledWith(WATCH.id, "change-1", "approve", { stepUpAnnounced: false });
    expect(text()).not.toContain("wants to change what happens");
    expect(getWatchV2Watch).toHaveBeenCalledWith(WATCH.id);
  });

  test("an instruction change that needs the passkey says so on the button and announces the step-up", async () => {
    vi.mocked(listWatchV2Firings).mockResolvedValue({ firings: [] });
    vi.mocked(listPrivacySubscriptionFirings).mockResolvedValue({ firings: [] });
    const change = { id: "change-2", requestedAt: 1_777_000_000_000, instructions: "Wait for me.", prefer: null, stepUpRequired: true };
    vi.mocked(getWatchInstructions).mockResolvedValue({ instructions: "Post a summary.", prefer: null, change });
    vi.mocked(decideWatchInstructions).mockResolvedValue({ instructions: "Wait for me.", prefer: null, change: null });
    vi.mocked(getWatchV2Watch).mockResolvedValue({ watch: WATCH });
    await mount(WATCH);
    const approve = [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Approve with passkey")!;
    expect(approve).toBeDefined();
    await act(async () => approve.click());
    await settle();
    expect(decideWatchInstructions).toHaveBeenCalledWith(WATCH.id, "change-2", "approve", { stepUpAnnounced: true });
    expect(text()).not.toContain("wants to change what happens");
  });
});
