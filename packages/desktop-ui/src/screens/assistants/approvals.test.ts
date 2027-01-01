// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StubApprovals } from "../../testing/approvals-stub.js";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { readyState, refusal } from "../../testing/library-stub.js";
import { approvalsScreen } from "./index.js";
import type { App } from "../../app/app.js";

const soon = Date.now() + 9 * 60_000;
const agent = { displayName: "Desk helper", clientName: "claude-code" };
const answer = { id: "a1", externalAgent: agent, createdAt: Date.now(), expiresAt: soon };
const answerDetail = {
  ...answer,
  status: "pending",
  question: "When does the ferry leave?",
  candidateAnswer: "At noon. See [the timetable](https://ferry.example.com/t).",
  candidateCitations: [
    {
      documentId: "d1",
      sourceType: "notes",
      title: "Trip plan",
      sourceUrl: "https://notes.example.com/1",
    },
  ],
  review: { policyFamilyId: "p1", policyFamilyName: "Balanced" },
};
const device = {
  requestId: "r1",
  kind: "ios",
  name: "Maya’s phone",
  status: "pending",
  verificationCode: "0417 92",
  expiresAt: soon,
  signIn: "passkey",
};

let library: StubApprovals;
let app: App;
let ui: TestApplication;

beforeEach(() => {
  library = new StubApprovals();
});
afterEach(async () => {
  await app.close();
  library.restore();
});

async function open(hello = {}): Promise<void> {
  ({ app, ui } = await openTestApp(readyState, hello));
  app.nav.push(approvalsScreen(app));
  await ui.settle();
}

/** Changes a list and lets the library say so, as it does when an assistant asks. */
async function arrive(topic: Parameters<StubApprovals["signal"]>[0]): Promise<void> {
  library.signal(topic);
  await ui.settle();
}

const answers = (...approvals: object[]): void =>
  void library.on("GET", "/admin/privacy/approvals", { approvals });
const devices = (...items: object[]): void =>
  void library.on("GET", "/admin/cloud-pairing/requests", { items });

describe("requests as they arrive", () => {
  it("says that notifications are off beside a request, and leads to the system's page", async () => {
    answers(answer);
    await open();
    expect(ui.find("approval-notifications-off")).toBeUndefined();
    ui.results.set("readComputer", { notifications: false });
    await app.readiness.refreshComputer();
    await ui.settle();
    await ui.act("approval-notifications-off-action");
    expect(ui.calls).toContainEqual({
      method: "openSystemSettings",
      params: { page: "notifications" },
    });
    answers();
    await arrive("answers");
    expect(ui.find("approval-notifications-off")).toBeUndefined();
  });

  it("shows a request once the library says it arrived, and drops it once decided elsewhere", async () => {
    await open();
    expect(ui.find("approvals-none")).toBeDefined();
    answers(answer);
    await arrive("answers");
    expect(ui.get("approval-answer-a1").props.title).toBe("Desk helper wants an answer");
    expect(app.library.approvals.count).toBe(1);
    answers();
    await arrive("answers");
    expect(ui.find("approval-answer-a1")).toBeUndefined();
    expect(app.library.approvals.count).toBe(0);
  });

  it("closes the decision on an open page when another device answered", async () => {
    library.imageUnderstanding = true;
    answers(answer);
    library.pictures({ d1: {} });
    library.on("GET", "/admin/privacy/approvals/a1", answerDetail && { approval: answerDetail });
    await open();
    await ui.act("approval-answer-a1");
    expect(ui.find("held-answer-approve")).toBeDefined();
    expect(ui.get("citation-0").props.icon).toMatchObject({
      asset: expect.stringContaining("/documents/d1/preview"),
    });
    answers();
    await arrive("answers");
    expect(ui.find("held-answer-approve")).toBeUndefined();
    expect(ui.get("request-gone").props.title).toContain("already answered");
    expect(ui.page.props).toMatchObject({ title: "Desk helper asked a question" });
    expect(ui.page.props.subtitle).toBeUndefined();
  });

  it.each([false, undefined])(
    "show the sources of an answer without pictures, without Image Understanding (%s)",
    async (on) => {
      library.imageUnderstanding = on;
      answers(answer);
      library.pictures({ d1: {} });
      library.on("GET", "/admin/privacy/approvals/a1", { approval: answerDetail });
      await open();
      await ui.act("approval-answer-a1");
      expect(ui.get("citation-0").props.icon).toMatchObject({ symbol: "source" });
      expect(library.to("POST", "/documents/bulk")).toEqual([]);
    },
  );

  it("says that requests could not be checked rather than that none wait", async () => {
    library.on("GET", "/admin/privacy/approvals", () => {
      throw refusal(500);
    });
    await open();
    expect(ui.find("approvals-none")).toBeUndefined();
    expect(ui.find("approvals-failure")).toBeDefined();
  });

  it("says so too when it could not learn what the library offers", async () => {
    library.on("GET", "/status", () => {
      throw refusal(500);
    });
    await open();
    expect(ui.find("approvals-none")).toBeUndefined();
    expect(ui.find("approvals-failure")).toBeDefined();
  });
});

describe("a held answer", () => {
  beforeEach(async () => {
    answers(answer);
    library.on("GET", "/admin/privacy/approvals/a1", { approval: answerDetail });
    library.on("POST", "/admin/privacy/approvals/a1/approve", {});
    library.on("POST", "/admin/privacy/approvals/a1/deny", {});
    await open();
    await ui.act("approval-answer-a1");
  });

  it("says that the assistant waits, and what approving means", () => {
    expect(ui.page.props.title).toBe("Desk helper is waiting");
    expect(ui.page.props.subtitle).toContain("Approve only if");
  });

  it("shows everything that approving shares, with each link's address", () => {
    const text = ui.text();
    expect(text).toContain("When does the ferry leave?");
    expect(text).toContain("(https://ferry.example.com/t)");
    expect(text).toContain("https://notes.example.com/1");
    expect(ui.get("reviewed-under").props.value).toBe("Balanced");
  });

  it("approves what was shown and leaves the page", async () => {
    await ui.act("held-answer-approve");
    expect(library.to("POST", "/admin/privacy/approvals/a1/approve")).toHaveLength(1);
    expect(ui.page.name).toBe("approvals");
  });

  it("does not send an answer that changed after it was shown", async () => {
    const changed = { ...answerDetail, candidateAnswer: "At noon, from pier 4." };
    library.on("GET", "/admin/privacy/approvals/a1", { approval: changed });
    await ui.act("held-answer-approve");
    expect(library.to("POST", "/admin/privacy/approvals/a1/approve")).toHaveLength(0);
    expect(ui.get("decision-failure").props.title).toContain("changed while you were reading");
    expect(ui.text()).toContain("pier 4");
    await ui.act("held-answer-approve");
    expect(library.to("POST", "/admin/privacy/approvals/a1/approve")).toHaveLength(1);
  });

  it("does not send an answer whose sources changed", async () => {
    const [source] = answerDetail.candidateCitations;
    const candidateCitations = [{ ...source, appUrl: "https://other.example.com" }];
    library.on("GET", "/admin/privacy/approvals/a1", {
      approval: { ...answerDetail, candidateCitations },
    });
    await ui.act("held-answer-approve");
    expect(library.to("POST", "/admin/privacy/approvals/a1/approve")).toHaveLength(0);
  });

  it("does not approve what was answered in the meantime", async () => {
    library.on("GET", "/admin/privacy/approvals/a1", {
      approval: { ...answerDetail, status: "denied" },
    });
    answers();
    await ui.act("held-answer-approve");
    expect(library.to("POST", "/admin/privacy/approvals/a1/approve")).toHaveLength(0);
    expect(ui.get("decision-failure").props.title).toContain("already answered");
  });

  it("keeps the request when the library could not take the decision", async () => {
    library.on("POST", "/admin/privacy/approvals/a1/deny", () => {
      throw refusal(500);
    });
    await ui.act("held-answer-deny");
    expect(ui.get("decision-failure").props.title).toBe(
      "This answer could not be declined. Try again.",
    );
    expect(app.library.approvals.count).toBe(1);
    expect(ui.find("held-answer-deny")).toBeDefined();
  });

  it("explains that the assistant's access changed", async () => {
    library.on("POST", "/admin/privacy/approvals/a1/approve", () => {
      throw refusal(409, "ANSWER_ACCESS_CHANGED");
    });
    await ui.act("held-answer-approve");
    expect(ui.get("decision-failure").props.title).toContain("may see changed");
  });
});

describe("a new device", () => {
  beforeEach(async () => {
    devices(device);
    library.on("POST", "/admin/cloud-pairing/decision", {});
    await open();
    expect(ui.get("approval-device-r1-card").props.message).toMatch(
      /^Approve only if you are setting it up now and it shows 0417 92\. Expires in .+\.$/,
    );
    await ui.act("approval-device-r1");
  });
  const decisions = () => library.to("POST", "/admin/cloud-pairing/decision");

  it("shows the code exactly and approves that device", async () => {
    expect(ui.get("device-code").props.text).toBe("0417 92");
    await ui.act("device-request-approve");
    expect(decisions().map(({ body }) => body)).toEqual([{ requestId: "r1", approve: true }]);
  });

  it("says when the computer brings its collector, and does not approve one it did not show", async () => {
    expect(ui.find("device-also-collects")).toBeUndefined();
    devices({ ...device, companion: { kind: "collector", name: "Studio" } });
    await ui.act("device-request-approve");
    expect(decisions()).toHaveLength(0);
    expect(ui.get("device-also-collects").props.text).toBe(
      "Approving also lets it collect sources from that computer.",
    );
    await ui.act("device-request-approve");
    expect(decisions().map(({ body }) => body)).toEqual([
      { requestId: "r1", approve: true, companion: true },
    ]);
  });

  it("does not approve a device that signed in differently than it was shown", async () => {
    devices({ ...device, otherGoogleAccount: true });
    await ui.act("device-request-approve");
    expect(decisions()).toHaveLength(0);
  });

  it("does not approve a device whose code changed under the same request", async () => {
    devices({ ...device, verificationCode: "5555 01" });
    await ui.act("device-request-approve");
    expect(decisions()).toHaveLength(0);
    expect(ui.get("device-code").props.text).toBe("5555 01");
  });

  it("asks for the passkey in the browser and sends the decision once more with it", async () => {
    let asked = 0;
    library.on("POST", "/admin/cloud-pairing/decision", () => {
      if (asked++ === 0) throw refusal(403, "STEP_UP_REQUIRED");
      devices();
      return {};
    });
    library.on("POST", "/admin/step-up/page", {
      ceremony: "c1",
      page: "https://library.example.com/confirm",
    });
    library.on("POST", "/admin/step-up/page/result", { stepUpId: "s1" });
    await ui.act("device-request-approve");
    expect(ui.find("passkey-message")).toBeDefined();
    expect(ui.calls).toContainEqual({
      method: "openUrl",
      params: { url: "https://library.example.com/confirm" },
    });
    await vi.waitFor(() => expect(ui.find("passkey-message")).toBeUndefined(), { timeout: 20_000 });
    expect(decisions().at(-1)?.headers).toEqual({ "x-omnesis-step-up": "s1" });
    expect(app.library.approvals.count).toBe(0);
  });

  it("changes nothing when the passkey is cancelled", async () => {
    library.on("POST", "/admin/cloud-pairing/decision", () => {
      throw refusal(403, "STEP_UP_REQUIRED");
    });
    library.on("POST", "/admin/step-up/page", {
      ceremony: "c1",
      page: "https://library.example.com/confirm",
    });
    library.on("POST", "/admin/step-up/page/result", () => {
      throw refusal(409, "STEP_UP_PENDING");
    });
    await ui.act("device-request-approve");
    await ui.act("passkey-cancel");
    expect(decisions()).toHaveLength(1);
    expect(ui.get("decision-failure").props.kind).toBe("info");
    expect(app.library.approvals.count).toBe(1);
  });

  it("offers to make every new device ask after one was refused", async () => {
    library.on("PUT", "/admin/cloud-relay/enrollment", {});
    await ui.act("device-request-deny");
    await ui.act("ask-always");
    expect(library.to("PUT", "/admin/cloud-relay/enrollment")[0]?.body).toEqual({ policy: "ask" });
    expect(ui.find("ask-always-saved")).toBeDefined();
  });
});

describe("a device answered from the list", () => {
  const decisions = () => library.to("POST", "/admin/cloud-pairing/decision");

  it("lets it in without agreeing to anything the card does not say", async () => {
    answers(answer);
    devices({ ...device, canTrustSignIn: true, rememberByDefault: true });
    library.on("POST", "/admin/cloud-pairing/decision", () => void devices());
    await open();
    expect(ui.find("approval-answer-a1")).toBeDefined();
    await ui.act("approval-device-r1-approve");
    expect(decisions().map(({ body }) => body)).toEqual([
      { requestId: "r1", approve: true, trustSignIn: false },
    ]);
    expect(ui.page.name).toBe("approvals");
    expect(ui.find("approval-device-r1-card")).toBeUndefined();
  });

  it("warns about a refused device, and offers to always ask", async () => {
    devices(device);
    library.on("POST", "/admin/cloud-pairing/decision", () => void devices());
    await open();
    await ui.act("approval-device-r1-deny");
    expect(decisions()[0]?.body).toEqual({ requestId: "r1", approve: false });
    expect(ui.find("ask-always")).toBeDefined();
    await ui.act("device-denied-done");
    expect(ui.page.name).toBe("approvals");
  });

  it("says why a device was not let in, and shows the code it has now", async () => {
    devices(device);
    await open();
    devices({ ...device, verificationCode: "5555 01" });
    await ui.act("approval-device-r1-approve");
    expect(decisions()).toHaveLength(0);
    expect(ui.find("waiting-devices-failure")).toBeDefined();
    expect(ui.get("approval-device-r1-card").props.message).toContain("5555 01");
  });

  it("says that the owner removed the device before", async () => {
    devices({ ...device, revokedDevice: true });
    await open();
    expect(ui.get("approval-device-r1-card").props.message).toContain("You removed this device");
  });
});

describe("a computer that asks to collect", () => {
  const join = {
    id: "j1",
    name: "Studio",
    machine: "studio",
    os: "linux",
    login: "maya@example.com",
    expiresAt: new Date(soon).toISOString(),
  };
  const PATH = "/admin/tailscale/join-requests";

  beforeEach(async () => {
    library.on("GET", "/status", { tailscaleEmbed: true });
    library.on("GET", PATH, { requests: [join] });
    library.on("POST", `${PATH}/j1/decision`, {});
    await open();
    expect(ui.get("tailscale-join-j1-card").props.message).toMatch(
      /^studio \(linux\) asks through Tailscale as maya@example\.com\. Approve only if you are setting it up now\. Expires in .+\.$/,
    );
    await ui.act("tailscale-join-j1");
  });

  it("says which computer it is and who asks, and lets it in once approved", async () => {
    expect(ui.page.props.title).toBe("Studio wants to collect for your library");
    expect(ui.text()).toContain("studio (linux)");
    expect(ui.text()).toContain("maya@example.com");
    await ui.act("tailscale-join-approve");
    expect(library.to("POST", `${PATH}/j1/decision`)[0]?.body).toMatchObject({ approve: true });
    expect(ui.page.name).not.toBe("join-request");
  });

  it("approves nothing once the request is no longer there", async () => {
    library.on("GET", PATH, { requests: [] });
    await ui.act("tailscale-join-approve");
    expect(library.to("POST", `${PATH}/j1/decision`)).toHaveLength(0);
    expect(ui.find("decision-failure")).toBeDefined();
  });
});

describe("watches", () => {
  const request = {
    id: "w1",
    integration: agent,
    interpretedCondition: { summary: "The ferry company writes" },
    revisionId: "rev1",
    revision: 1,
    expiresAt: soon,
  };
  const detail = {
    ...request,
    workflowHandle: "ferry",
    status: "pending",
    workflow: { purpose: "To rebook in time" },
    reaction: { instruction: "Tell the owner" },
    firingEstimate: { perDay: 0.4, basis: "matches", samples: [{ docId: "d7", title: "Pier" }] },
  };
  const change = { id: "c1", instructions: "Book the next one" };

  beforeEach(() => {
    library.on("GET", "/status", {
      lab: { watches: true },
      capabilities: { watchInstructionsDecide: {} },
    });
  });

  it("approves the revision that was read, and not one that replaced it", async () => {
    library.imageUnderstanding = true;
    library.on("GET", "/admin/privacy/subscription-approvals", { approvals: [request] });
    library.on("GET", "/admin/privacy/subscription-approvals/w1", { approval: detail });
    library.on("POST", "/admin/privacy/subscription-approvals/w1/resolve", {});
    await open();
    library.pictures({ d7: {} });
    await ui.act("approval-watch-request-w1");
    expect(ui.get("watch-example-0").props.icon).toMatchObject({
      asset: expect.stringContaining("/documents/d7/preview"),
    });
    expect(ui.get("watch-request-estimate").props.text).toContain("About 0.4 matches per day");
    library.on("GET", "/admin/privacy/subscription-approvals/w1", {
      approval: { ...detail, reaction: { instruction: "Forward it" } },
    });
    await ui.act("watch-request-approve");
    const sent = () => library.to("POST", "/admin/privacy/subscription-approvals/w1/resolve");
    expect(sent()).toHaveLength(0);
    expect(ui.get("watch-request-reaction").props.text).toBe("Forward it");
    await ui.act("watch-request-approve");
    expect(sent()[0]?.body).toEqual({ decision: "approve" });
  });

  it("stays after an approval to say that the Claude task still has to be confirmed", async () => {
    const waits = {
      ...detail,
      deliverTo: {
        format: "claude_task",
        host: "tasks.example.com",
        triggerId: "t1",
        awaitingOwner: true,
        askConnectionName: "Desk helper",
      },
      firingEstimate: {
        perDay: 1.5,
        basis: "matches",
        samples: [{ docId: "d1", title: "Ferry timetable", sourceId: "mail:two" }],
      },
    };
    library.on("GET", "/admin/privacy/subscription-approvals", { approvals: [request] });
    library.on("GET", "/admin/privacy/subscription-approvals/w1", { approval: waits });
    library.on("POST", "/admin/privacy/subscription-approvals/w1/resolve", () => {
      library.on("GET", "/admin/privacy/subscription-approvals", { approvals: [] });
      library.on("GET", "/admin/privacy/subscription-approvals/w1", {
        approval: { ...waits, status: "approved", resolvedBy: "owner", resolvedAt: Date.now() },
      });
      return {};
    });
    await open();
    await ui.act("approval-watch-request-w1");
    await ui.act("watch-request-approve");
    expect(ui.page.props.title).toBe("You approved");
    expect(ui.get("watch-request-outcome").props).toMatchObject({
      kind: "ready",
      title: "You approved",
      message: expect.stringContaining("task is not confirmed") as string,
    });
    expect(ui.get("watch-request-task").props.text).toContain("Not confirmed yet");
    expect(ui.get("watch-example-0").props.title).toBe("Ferry timetable");
    expect(ui.find("watch-request-approve")).toBeUndefined();
  });

  it.each([
    ["approved", "owner", "You approved"],
    ["denied", "owner", "You declined"],
    ["denied", "policy", "Refused by your privacy policy"],
    ["expired", null, "Expired without a decision"],
  ])(
    "says how a request that is %s by %s ended, with nothing to decide",
    async (status, by, title) => {
      library.on("GET", "/admin/privacy/subscription-approvals", { approvals: [request] });
      library.on("GET", "/admin/privacy/subscription-approvals/w1", {
        approval: { ...detail, status, resolvedBy: by, resolvedAt: Date.now() },
      });
      await open();
      await ui.act("approval-watch-request-w1");
      expect(ui.page.props.title).toBe(title);
      expect(ui.get("watch-request-condition").props.text).toBe("The ferry company writes");
      expect(ui.find("watch-request-approve")).toBeUndefined();
      expect(ui.find("watch-request-deny")).toBeUndefined();
    },
  );

  it.each([
    {
      check: "could not complete",
      cause: "request_failed",
      rationale: "",
      says: "The automatic privacy check could not complete, so it left the decision to you.",
      answer: "watch-request-approve",
      decision: "approve",
    },
    {
      check: "was not sure enough to decide",
      cause: "low_confidence",
      rationale: "The crossing may say where you are going.",
      says: "The privacy check was not sure enough to decide, so it left the decision to you.",
      answer: "watch-request-deny",
      decision: "deny",
    },
  ])(
    "leaves the decision to the owner when the privacy check $check",
    async ({ cause, rationale, says, answer, decision }) => {
      library.on("GET", "/admin/privacy/subscription-approvals", { approvals: [request] });
      library.on("GET", "/admin/privacy/subscription-approvals/w1", {
        approval: {
          ...detail,
          // Without it the check stands higher on the page.
          firingEstimate: null,
          privacyReview: {
            policyFamilyId: "guarded",
            policyFamilyName: "Guarded",
            findings: [],
            rationale,
            fallbackCause: cause,
          },
        },
      });
      library.on("POST", "/admin/privacy/subscription-approvals/w1/resolve", {});
      await open();
      await ui.act("approval-watch-request-w1");
      expect(ui.text()).toContain(says);
      expect(ui.find("watch-request-check-reason")?.props.text).toBe(rationale || undefined);
      expect(ui.find("watch-request-approve")).toBeDefined();
      expect(ui.find("watch-request-deny")).toBeDefined();
      await ui.act(answer);
      const sent = library.to("POST", "/admin/privacy/subscription-approvals/w1/resolve");
      expect(sent.map(({ body }) => body)).toEqual([{ decision }]);
    },
  );

  it("is found in a library that does not count what waits", async () => {
    library.on("GET", "/admin/watch/pending-decisions", () => {
      throw refusal(404);
    });
    library.on("GET", "/admin/watch/watches", {
      watches: [
        { id: "w8", name: "tide" },
        { id: "w9", name: "ferry", label: "Ferry news", instructionsChange: { id: "c1" } },
      ],
    });
    await open();
    expect(app.library.approvals.count).toBe(1);
    expect(ui.find("approval-watch-change-w9")).toBeDefined();
  });

  it("names the change it keeps or approves, and none that replaced it", async () => {
    library.on("GET", "/admin/watch/pending-decisions", {
      instructionChanges: 1,
      watchIds: ["w9"],
    });
    library.on("GET", "/admin/watch/watches", {
      watches: [{ id: "w9", name: "ferry", label: "Ferry news", instructionsChange: { id: "c1" } }],
    });
    library.on("GET", "/admin/watch/watches/w9/instructions", {
      instructions: "Tell the owner",
      change,
    });
    library.on("POST", "/admin/watch/watches/w9/instructions/decide", {});
    await open();
    await ui.act("approval-watch-change-w9");
    expect(ui.get("watch-change-current").props.text).toBe("Tell the owner");
    expect(ui.get("watch-change-proposed").props.text).toBe("Book the next one");
    await ui.act("watch-change-keep");
    expect(library.to("POST", "/admin/watch/watches/w9/instructions/decide")[0]?.body).toEqual({
      changeId: "c1",
      decision: "keep",
    });
  });
});

describe("a Claude task an assistant named for its watch", () => {
  it("waits in the list, and opens the watch that asks to confirm it", async () => {
    library.on("GET", "/status", { lab: { watches: true } });
    library.on("GET", "/admin/watch/pending-decisions", {
      instructionChanges: 0,
      taskConfirmations: 1,
      watchIds: ["w9"],
    });
    library.on("GET", "/admin/watch/watches", {
      watches: [{ id: "w9", name: "ferry", label: "Ferry news", awaitingTaskConfirmation: true }],
    });
    await open();
    expect(app.library.approvals.count).toBe(1);
    expect(ui.get("approval-watch-task-w9").props.title).toContain("Ferry news");
    await ui.act("approval-watch-task-w9");
    expect(ui.page).toMatchObject({ name: "watch", props: { title: "Ferry news" } });
  });
});

describe("notifications", () => {
  const posted = () => ui.calls.filter(({ method }) => method === "notify");

  it("says nothing about what already waited, and tells each new request once", async () => {
    answers(answer);
    await open({ hidden: true });
    expect(posted()).toHaveLength(0);
    answers(answer, { ...answer, id: "a2" });
    await arrive("answers");
    await arrive("answers");
    expect(posted()).toHaveLength(1);
    // It can show on a locked screen, so it names nobody.
    expect(JSON.stringify(posted())).not.toContain("Desk helper");
    answers(answer);
    await arrive("answers");
    expect(ui.calls).toContainEqual({
      method: "withdrawNotification",
      params: { id: "omnesis.approval.answer:a2" },
    });
  });

  it("notifies about a held answer while the window is in front, without leaving the page", async () => {
    await open();
    app.show("search");
    await ui.settle();
    answers(answer);
    await arrive("answers");
    expect(posted()).toMatchObject([{ params: { notification: { urgent: true } } }]);
    expect(app.nav.place).toBe("search");
    expect(ui.page.name).not.toBe("held-answer");
    devices(device);
    await arrive("devices");
    expect(posted()).toHaveLength(1);
  });

  it("takes a notification away once its request is open", async () => {
    await open();
    app.show("search");
    answers(answer);
    await arrive("answers");
    expect(ui.calls.some(({ method }) => method === "withdrawNotification")).toBe(false);
    await ui.act("sidebar-approvals");
    expect(ui.page.name).toBe("held-answer");
    expect(ui.calls).toContainEqual({
      method: "withdrawNotification",
      params: { id: `omnesis.approval.answer:${answer.id}` },
    });
  });

  it("keeps a newer request when an older, slower read ends after it", async () => {
    await open({ hidden: true });
    let finish = (_: object): void => {};
    library.on(
      "GET",
      "/admin/privacy/approvals",
      () => new Promise((resolve) => (finish = resolve)),
    );
    await arrive("answers");
    answers(answer);
    await arrive("answers");
    finish({ approvals: [] });
    await ui.settle();
    expect(app.session.library!.approvals.waiting).toHaveLength(1);
    expect(ui.calls.some(({ method }) => method === "withdrawNotification")).toBe(false);
  });

  it("opens the request that a notification was about", async () => {
    answers(answer);
    library.on("GET", "/admin/privacy/approvals/a1", { approval: answerDetail });
    await open({ hidden: true });
    ui.runtime.receive({
      type: "app",
      name: "notification",
      value: "omnesis.approval.answer:a1",
    });
    await ui.settle();
    expect(ui.page.name).toBe("held-answer");
    ui.runtime.receive({
      type: "app",
      name: "notification",
      value: "omnesis.approval.answer:gone",
    });
    await ui.settle();
    expect(ui.calls.some(({ method }) => method === "toast")).toBe(true);
  });
});
