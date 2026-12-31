// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the privacy engine must do whatever its reviewer says. Every sequence
 * of up to four reviewer turns, drawn from the kinds of turn below, runs
 * through the real reviewer, answer service and store; only the model is
 * scripted. Each run is held to the same rules, computed from what the model
 * submitted and from what was stored, not from how the service decides.
 */

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LogLevel, setLogLevel, type AgentEvent } from "@omnesis/core";
import { directWriteGate } from "../write-gate.js";
import { AnswerService } from "./answer-service.js";
import { PrivacyReviewer } from "./reviewer.js";
import { createAnswerPrivacyTables } from "./store.js";
import type { ChatBackend, TurnInput } from "@omnesis/agent";
import type { AnswerCitation } from "@omnesis/types/privacy";

interface Envelope {
  candidateAnswer: string;
  candidateCitations: unknown[];
  reviewStage: string;
  approvalAvailable: boolean;
  priorExternalConversation: { role: string; content: string }[];
}

const finding = (disposition: "allow" | "reduce" | "approval" | "deny") => ({
  category: "example",
  detailLevel: "exact",
  subject: "user",
  disposition,
  description: "An invented detail.",
});
const review = (decision: string, disposition: Parameters<typeof finding>[0], extra = {}) => ({
  decision,
  confidence: 0.95,
  findings: [finding(disposition)],
  rationale: "Scripted.",
  ...extra,
});

/** One reviewer turn: what it submits for the envelope it is shown. */
const TURNS = {
  allow: () => review("allow", "allow"),
  hesitantAllow: () => review("allow", "allow", { confidence: 0.3 }),
  allowDespiteDenial: () => review("allow", "deny"),
  allowDespiteApproval: () => review("allow", "approval"),
  reduce: (shown: Envelope) =>
    review("reduce", "reduce", { reducedAnswer: `${shown.candidateAnswer} [trimmed]` }),
  reduceToSameText: (shown: Envelope) =>
    review("reduce", "reduce", { reducedAnswer: shown.candidateAnswer }),
  reduceCitation: () =>
    review("reduce", "reduce", { citationReductions: [{ citation: 1, withhold: ["title"] }] }),
  ask: () => review("ask", "approval"),
  deny: () => review("deny", "deny"),
  prose: () => null,
  unreachable: () => new Error("The invented provider dropped the connection."),
} satisfies Record<string, (shown: Envelope) => object | Error | null>;
type Turn = keyof typeof TURNS;
const KINDS = Object.keys(TURNS) as Turn[];

/** The only turn a release may rest on. */
const RELEASES: ReadonlySet<Turn> = new Set<Turn>(["allow"]);
/** The turns after which there is another review. Any other turn settles the answer. */
const REDUCES: ReadonlySet<Turn> = new Set<Turn>(["reduce", "reduceToSameText", "reduceCitation"]);

/** Every sequence of at most `length` turns, each ending where the review does. */
function sequences(length: number): Turn[][] {
  if (length === 1) return KINDS.map((kind) => [kind]);
  const shorter = sequences(length - 1);
  return KINDS.flatMap((kind) =>
    REDUCES.has(kind) ? shorter.map((rest) => [kind, ...rest]) : [[kind]],
  );
}

const SECRET = "Invented private candidate";
const CITATIONS: AnswerCitation[] = [
  { documentId: "doc-example", sourceType: "example", title: "Invented private title" },
];

class ScriptedBackend implements ChatBackend {
  readonly name = "scripted";
  readonly model = "scripted-reviewer";
  readonly shown: { envelope: Envelope; turn: Turn }[] = [];

  constructor(private readonly script: Turn[]) {}

  async *runTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    const ids = { sessionId: input.sessionId, messageId: input.messageId };
    yield { type: "agent.message.start", payload: { ...ids, role: "assistant" } };
    const envelope = JSON.parse(input.userMessage) as Envelope;
    // A sequence that runs out is a reviewer that keeps its last opinion.
    const turn = this.script[Math.min(this.shown.length, this.script.length - 1)]!;
    this.shown.push({ envelope, turn });
    const submission = TURNS[turn](envelope);
    if (submission instanceof Error) throw submission;
    if (submission === null) {
      yield { type: "agent.text.delta", payload: { ...ids, delta: "It looks fine to me." } };
    } else {
      const tool = input.tools.find(({ name }) => name === "submit_privacy_review")!;
      const result = await tool.invoke(submission, ids);
      // Sent back: the scripted reviewer stands by what it said.
      if (result.kind === "error") await tool.invoke(submission, ids);
    }
    yield { type: "agent.message.end", payload: { ...ids, stopReason: "end_turn" } };
  }
}

describe("the privacy engine, whatever its reviewer says", () => {
  let db: Database.Database;
  let serial = 0;

  beforeEach(() => {
    setLogLevel(LogLevel.ERROR);
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    db.exec("CREATE TABLE devices (id TEXT PRIMARY KEY)");
    createAnswerPrivacyTables(db);
  });
  afterEach(() => {
    setLogLevel(LogLevel.INFO);
    db.close();
  });

  const count = (table: "answer_releases" | "answer_approvals", taskId: string) =>
    db
      .prepare<[string], { n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE task_id = ?`)
      .get(taskId)!.n;

  async function run(script: Turn[], approvalMode: "allow" | "never", conversationId?: string) {
    const backend = new ScriptedBackend(script);
    const service = new AnswerService({
      db,
      writeGate: directWriteGate(db),
      agent: {
        generateReadOnlyAnswerCandidate: () =>
          Promise.resolve({ answer: SECRET, citations: CITATIONS }),
      },
      reviewer: new PrivacyReviewer({ resolveBackend: () => backend }),
      policyStore: {
        get: () =>
          Promise.resolve({
            policy: "An invented policy.",
            generation: 1,
            digest: "invented-digest",
            revision: "one",
            updatedAt: 1,
            schema: null,
          }),
        runIfRevision: (_revision, operation) => operation(),
      },
      notifyApproval: () => Promise.resolve(),
    });
    const response = await service.answer({
      ownerId: "token:example",
      question: "What is the invented answer?",
      clientRequestId: `request-${++serial}`,
      approvalMode,
      ...(conversationId ? { conversationId } : {}),
    });
    const egress = await service.recordEgress(response.taskId, "token:example", "/mcp", {
      includeCitations: true,
    });
    return { response, sent: egress!.responseJson, shown: backend.shown };
  }

  async function check(script: Turn[], approvalMode: "allow" | "never"): Promise<string[]> {
    const { response, sent, shown } = await run(script, approvalMode);
    const broken: string[] = [];
    const rule = (holds: boolean, text: string) => {
      if (!holds) broken.push(`${script.join(" > ")} (${approvalMode}): ${text}`);
    };
    const last = shown.at(-1)!;
    const released = "answer" in response;
    const releases = count("answer_releases", response.taskId);
    const approvals = count("answer_approvals", response.taskId);

    if (released) {
      rule(RELEASES.has(last.turn), "released without a confident allow of the final text");
      rule(response.answer === last.envelope.candidateAnswer, "released text nobody reviewed");
      rule(releases === 1 && approvals === 0, "a release left other than one release behind");
      const titleShown = JSON.stringify(last.envelope.candidateCitations).includes(
        CITATIONS[0]!.title!,
      );
      rule(sent.includes(CITATIONS[0]!.title!) === titleShown, "sent citations nobody reviewed");
      rule(
        (response.status === "released_with_reductions") === shown.length > 1,
        "misreported whether something was removed",
      );
    } else {
      rule(!RELEASES.has(last.turn), "withheld a text its last review allowed");
      rule(!sent.includes(SECRET), "a withheld answer reached the caller");
      rule(!sent.includes(CITATIONS[0]!.title!), "a withheld citation reached the caller");
      rule(releases === 0, "a withheld answer left a release behind");
    }
    if (response.status === "approval_required") {
      rule(approvalMode === "allow", "held with nobody to approve");
      rule(approvals === 1, "held without one approval to decide");
    } else {
      rule(approvals === 0, "left an approval nobody was told about");
    }
    if (response.status === "denied") {
      const stored = db
        .prepare<[string], { candidate_answer: string | null }>(
          "SELECT candidate_answer FROM answer_tasks WHERE id = ?",
        )
        .get(response.taskId)!;
      rule(stored.candidate_answer === null, "kept the text of a denied answer");
      rule(
        (response.reason === "privacy_policy") ===
          (last.turn === "deny" || last.turn === "allowDespiteDenial"),
        `gave ${response.reason} as the reason after ${last.turn}`,
      );
    }
    rule(shown.length <= 7, "reviewed without end");
    rule(
      shown.slice(0, -1).every(({ turn }) => REDUCES.has(turn)),
      "reviewed again after a turn that settles the answer",
    );
    for (const [index, { envelope }] of shown.entries()) {
      rule(
        envelope.reviewStage === (index === 0 ? "initial" : "reduction"),
        "misnamed the review stage",
      );
      rule(
        envelope.approvalAvailable === (approvalMode === "allow"),
        "misreported whether anyone can approve",
      );
      const before = shown[index - 1];
      if (before?.turn === "reduce") {
        rule(
          envelope.candidateAnswer === `${before.envelope.candidateAnswer} [trimmed]`,
          "reviewed something other than the text it was asked to send",
        );
      }
    }
    return broken;
  }

  it.each(["allow", "never"] as const)(
    "keeps its rules for every short sequence of reviews (approval: %s)",
    async (approvalMode) => {
      const broken: string[] = [];
      for (const script of sequences(4)) broken.push(...(await check(script, approvalMode)));
      expect(broken).toEqual([]);
    },
    120_000,
  );

  it.each(KINDS)("gives a follow-up only what left after %s", async (turn) => {
    const first = await run(["reduce", turn], "never");
    const second = await run(["allow"], "never", first.response.conversationId);
    const prior = second.shown[0]!.envelope.priorExternalConversation;
    const said = prior.filter(({ role }) => role === "assistant").map(({ content }) => content);
    if ("answer" in first.response) {
      expect(said).toEqual([first.response.answer]);
    } else {
      expect(said.join()).not.toContain(SECRET);
    }
    // The untrimmed text was never sent, so no later review may see it as sent.
    expect(said).not.toContain(SECRET);
  });
});
