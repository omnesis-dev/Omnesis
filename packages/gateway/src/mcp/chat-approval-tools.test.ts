// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatApprovalService } from "../privacy/chat-approvals.js";
import { ANSWER_MCP_SUPPORTED_VERSIONS, registerAnswerMcpTools } from "./answer-server.js";
import {
  APPROVAL_APP_META_KEY,
  APPROVAL_APP_MIME_TYPE,
  APPROVAL_APP_URI,
  registerChatApprovalTools,
  type ChatApprovalsBinding,
} from "./chat-approval-tools.js";
import type { AnswerMcpClient, AnswerMcpResponse } from "./answer-server.js";
import type { ApprovalHookAdapter, ApprovalHookPending } from "../privacy/approval-hook.js";
import type { ApprovalDecisionAuthority } from "../privacy/approval-authority.js";

const HELD_ANSWER = "Fictional held answer: the dentist appointment is on Tuesday";
const CITATIONS = [
  {
    documentId: "invented-calendar:1",
    sourceType: "invented-calendar",
    title: "Dentist appointment",
    timestamp: "2027-03-09T10:00:00.000Z",
    sourceUrl: "https://calendar.example.com/e/1",
  },
  { documentId: "invented-chat:2", sourceType: "invented-chat", appUrl: "invented-chat://t/2" },
];
const HELD_SOURCES = [
  {
    title: "Dentist appointment",
    sourceType: "invented-calendar",
    source: "Invented Calendar",
    timestamp: "2027-03-09T10:00:00.000Z",
    url: "https://calendar.example.com/e/1",
    appUrl: null,
  },
  {
    title: null,
    sourceType: "invented-chat",
    source: "invented-chat",
    timestamp: null,
    url: null,
    appUrl: "invented-chat://t/2",
  },
];
const SOURCE_ICON = "data:image/png;base64,AAAA";
const RELEASED_ANSWER = "Fictional released answer.";
const APPROVAL_ID = "approval-fictional";
const TASK_ID = "task-fictional";

const base = { workflowId: "wf-fictional", conversationId: "conv-fictional", taskId: TASK_ID };

/** An approval of an answer, the way the privacy store's adapter serves it. */
function answerFixture(heldAnswer = HELD_ANSWER, candidateCitations: object[] = []) {
  let record: ApprovalHookPending = {
    kind: "answer",
    id: APPROVAL_ID,
    status: "pending",
    expiresAt: null,
    disclosure: {
      externalAgent: { displayName: "Research agent" },
      question: "When is my next appointment?",
      workflowPurpose: "Plan the week",
      workflowName: "Weekly planning",
      candidateAnswer: heldAnswer,
      candidateCitations,
      review: { findings: [{ description: "Mentions a health appointment." }] },
    },
  };
  const decisions: Array<{ decision: string; authority: ApprovalDecisionAuthority }> = [];
  const adapter: ApprovalHookAdapter = {
    kind: "answer",
    list: () => [record],
    get: (id) => (id === APPROVAL_ID ? record : null),
    resolve: async (_id, decision, _pending, authority) => {
      decisions.push({ decision, authority });
      record = { ...record, status: decision === "approve" ? "approved" : "denied" };
    },
  };
  const response = (): AnswerMcpResponse =>
    record.status === "approved"
      ? { ...base, status: "released", releaseId: "rel-fictional", answer: RELEASED_ANSWER }
      : record.status === "denied"
        ? { ...base, status: "denied", reason: "user_denied" }
        : {
            ...base,
            status: "approval_required",
            approvalId: APPROVAL_ID,
            approvalExpiresAt: 1_900_000_000_000,
          };
  const client = {
    submit: vi.fn(async () => ({ response: response(), profile: null })),
    getTask: vi.fn(async (_taskId: string) => response()),
  };
  return {
    adapter,
    decisions,
    client: client as typeof client & AnswerMcpClient,
    decideInOmnesis: (status: "approved" | "denied") => {
      record = { ...record, status };
    },
    change: () => {
      record = {
        ...record,
        disclosure: { ...(record.disclosure as object), question: "A different question" },
      };
    },
  };
}

const closeables: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.allSettled(closeables.splice(0).map((each) => each.close()));
});

interface Setup {
  /** The level's choice. Both ways are on unless a test is about which is. */
  asks?: Partial<ChatApprovalsBinding["asks"]>;
  citations?: object[];
  capabilities?: Record<string, unknown>;
  clientName?: string;
  heldAnswer?: string;
  protocol?: "2026-07-28" | "2025-11-25";
  passkey?: boolean;
  elicit?: (request: { params: Record<string, unknown> }) => Record<string, unknown>;
  /** Whether the level still allows in-chat approvals when a request is served. */
  allowed?: () => boolean;
}

async function setup({
  asks = {},
  citations = [],
  capabilities = { elicitation: { form: {}, url: {} } },
  clientName = "fixture-client",
  heldAnswer = HELD_ANSWER,
  protocol = "2026-07-28",
  elicit,
  allowed = () => true,
}: Setup = {}) {
  const fixture = answerFixture(heldAnswer, citations);
  const service = new ChatApprovalService({
    adapters: [fixture.adapter],
    watchApprovalNeedsPasskey: () => false,
    sourceMeta: () => ({ "invented-calendar": { label: "Invented Calendar", icon: SOURCE_ICON } }),
  });
  const binding: ChatApprovalsBinding = {
    service,
    grantId: "grant-fictional",
    asks: { cards: true, terminal: true, show: "answer", ...asks },
    linkUrl: (link) => `https://gateway.example.com/portal/approval-link#${link}`,
    omnesisUrl: (view) => `https://gateway.example.com/portal/audit/approvals/${view.approvalId}`,
  };
  // Served as the gateway serves /mcp: a fresh server per stateless request.
  const handler = createMcpHandler(
    async () => {
      const server = new McpServer(
        { name: "omnesis", version: "test" },
        {
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
          supportedProtocolVersions: [...ANSWER_MCP_SUPPORTED_VERSIONS],
        },
      );
      const on = allowed();
      registerAnswerMcpTools(server, fixture.client, on ? { approvals: binding } : {});
      if (on && binding.asks.cards) registerChatApprovalTools(server, binding);
      return server;
    },
    { legacy: "stateless", responseMode: "sse" },
  );
  const transport = new StreamableHTTPClientTransport(new URL("https://omnesis.test/mcp"), {
    fetch: (input, init) => handler.fetch(new Request(input, init)),
  });
  const client =
    protocol === "2026-07-28"
      ? new Client(
          { name: clientName, version: "1" },
          {
            versionNegotiation: { mode: { pin: protocol } },
            defaultCacheTtlMs: 0,
            capabilities: capabilities as never,
          },
        )
      : new Client(
          { name: "fixture-client", version: "1" },
          { supportedProtocolVersions: [protocol], versionNegotiation: { mode: "legacy" } },
        );
  const elicitations: Array<Record<string, unknown>> = [];
  if (protocol === "2026-07-28" && capabilities["elicitation"])
    client.setRequestHandler("elicitation/create", async (request) => {
      elicitations.push(request.params as Record<string, unknown>);
      return (elicit?.(request as never) ?? { action: "cancel" }) as never;
    });
  await client.connect(transport);
  closeables.push(client, transport);
  const ask = async () => {
    const result = await client.callTool({
      name: "ask_omnesis",
      arguments: { question: "When is my next appointment?", requestId: "req-fictional" },
    });
    return result as {
      content: Array<{ type: string; text: string }>;
      structuredContent?: Record<string, unknown>;
    };
  };
  return { ...fixture, service, mcp: client, elicitations, ask };
}

function text(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map((block) => block.text).join("\n");
}

describe("approvals in the agent's client", () => {
  it("asks once in a form, applies the owner's answer and returns the released result", async () => {
    const built = await setup({
      elicit: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    const result = await built.ask();
    expect(built.elicitations).toHaveLength(1);
    const form = built.elicitations[0]!;
    expect(form["mode"] ?? "form").toBe("form");
    expect(String(form["message"])).toContain("When is my next appointment?");
    // The owner reads the answer in the form itself; the model never gets it.
    expect(String(form["message"])).toContain(HELD_ANSWER);
    expect(JSON.stringify(form["requestedSchema"])).toContain("Share answer");
    expect(built.decisions).toEqual([{ decision: "approve", authority: "mcp-form" }]);
    // The retried call read the task the form was about; it did not ask again.
    expect(built.client.submit).toHaveBeenCalledTimes(1);
    expect(built.client.getTask).toHaveBeenCalledWith(TASK_ID, expect.anything());
    expect(result.structuredContent).toMatchObject({ status: "released" });
    expect(text(result)).toContain(RELEASED_ANSWER);
  });

  it.each([
    ["a terminal client", "claude-code", { elicitation: { form: {}, url: {} } }],
    ["any other client", "fixture-client", { elicitation: { form: {} } }],
  ])(
    "never stops %s at a question unless the level asks in the terminal",
    async (_name, clientName, capabilities) => {
      const built = await setup({ asks: { terminal: false }, clientName, capabilities });
      const held = await built.ask();
      expect(held.structuredContent).toMatchObject({ status: "approval_required" });
      expect(text(held)).toContain("get_answer_status");
      // The owner approves in Omnesis; the agent reads it with nothing to answer in its client.
      built.decideInOmnesis("approved");
      const status = (await built.mcp.callTool({
        name: "get_answer_status",
        arguments: { taskId: TASK_ID },
      })) as { structuredContent?: unknown };
      expect(status.structuredContent).toMatchObject({ status: "released" });
      expect(built.elicitations).toHaveLength(0);
    },
  );

  it("asks in the terminal without offering a card when only that is on", async () => {
    const built = await setup({ asks: { cards: false } });
    const result = await built.ask();
    expect(built.elicitations).toHaveLength(1);
    expect(text(result)).not.toContain("show_approval");
    const tools = (await built.mcp.listTools()).tools.map((tool) => tool.name);
    expect(tools).not.toContain("show_approval");
  });

  it("offers no card to a client that renders them when only the terminal is on", async () => {
    const built = await setup({
      asks: { cards: false },
      capabilities: {
        elicitation: { form: {} },
        extensions: { "io.modelcontextprotocol/ui": {} },
      },
    });
    const result = await built.ask();
    expect(built.elicitations).toHaveLength(0);
    expect(text(result)).not.toContain("show_approval");
  });

  it("names every source in the form that would share them", async () => {
    const built = await setup({ citations: CITATIONS });
    await built.ask();
    const message = String(built.elicitations[0]!["message"]);
    expect(message).toContain("Sources also shared:");
    expect(message).toContain("- Dentist appointment (Invented Calendar, 2027-03-09)");
    expect(message).toContain("https://calendar.example.com/e/1");
    expect(message).toContain("invented-chat://t/2");
  });

  it("counts the sources in what a terminal line must fit", async () => {
    const short = await setup({ clientName: "claude-code", citations: CITATIONS.slice(0, 1) });
    await short.ask();
    expect(short.elicitations[0]!["message"]).toBe(
      `Share this answer with Research agent? ${HELD_ANSWER} · Sources also shared: Dentist appointment (Invented Calendar, 2027-03-09)`,
    );
    const long = await setup({
      clientName: "claude-code",
      citations: [...CITATIONS, ...CITATIONS, ...CITATIONS],
    });
    await long.ask();
    expect(long.elicitations[0]!["message"]).toContain("Read it in full: https://");
  });

  it("leaves a declined form to Omnesis and never asks about the same request twice", async () => {
    const built = await setup({ elicit: () => ({ action: "decline" }) });
    const first = await built.ask();
    expect(first.structuredContent).toMatchObject({ status: "approval_required" });
    expect(built.decisions).toEqual([]);
    const second = await built.ask();
    expect(second.structuredContent).toMatchObject({ status: "approval_required" });
    expect(built.elicitations).toHaveLength(1);
  });

  it.each([
    ["accept", "approve", "released"],
    ["decline", "deny", "denied"],
  ])("takes %s on a plain form as %s", async (action, decision, status) => {
    const built = await setup({ clientName: "claude-code", elicit: () => ({ action }) });
    const result = await built.ask();
    const [form] = built.elicitations;
    expect(form!["requestedSchema"]).toMatchObject({ properties: {} });
    expect(form!["message"]).toBe(`Share this answer with Research agent? ${HELD_ANSWER}`);
    expect(built.decisions).toEqual([{ decision, authority: "mcp-form" }]);
    expect(result.structuredContent).toMatchObject({ status });
  });

  it("leaves a plain form the user closed, or none was there to see, to Omnesis", async () => {
    const built = await setup({ clientName: "claude-code", elicit: () => ({ action: "cancel" }) });
    const result = await built.ask();
    expect(built.decisions).toEqual([]);
    expect(result.structuredContent).toMatchObject({ status: "approval_required" });
  });

  it("puts the address to read a long answer ahead of it, on one line", async () => {
    const built = await setup({
      clientName: "claude-code",
      heldAnswer: ["Fictional agenda:", "1. Forecasts", "", "2. Travel ".repeat(40)].join("\n"),
    });
    await built.ask();
    const message = String(built.elicitations[0]!["message"]);
    expect(message).toMatch(
      /^Share this answer with Research agent\? Read it in full: https:\/\/gateway\.example\.com\/portal\/audit\/approvals\/approval-fictional — Fictional agenda: · 1\. Forecasts · 2\. Travel/,
    );
    expect(message).not.toContain("\n");
  });

  it("never lets an accept without a choice approve for any other client", async () => {
    // Some clients accept a form on their own, with no content, when running unattended.
    const built = await setup({ elicit: () => ({ action: "accept", content: {} }) });
    await built.ask().catch(() => {});
    expect(built.elicitations[0]!["requestedSchema"]).toMatchObject({ required: ["decision"] });
    expect(built.decisions).toEqual([]);
  });

  it("asks again about a request that changed after the first form", async () => {
    const built = await setup({ elicit: () => ({ action: "cancel" }) });
    await built.ask();
    built.change();
    await built.ask();
    expect(built.elicitations).toHaveLength(2);
    expect(String(built.elicitations[1]!["message"])).toContain("A different question");
  });

  it("lets a decision made in Omnesis while the form was open win", async () => {
    let decideInOmnesis = (_status: "approved" | "denied") => {};
    const built = await setup({
      elicit: () => {
        decideInOmnesis("denied");
        return { action: "accept", content: { decision: "approve" } };
      },
    });
    decideInOmnesis = built.decideInOmnesis;
    const result = await built.ask();
    expect(built.decisions).toEqual([]);
    expect(result.structuredContent).toMatchObject({ status: "denied" });
    expect(text(result)).toContain("already decided this in Omnesis");
  });

  it("drops a form answer given to words that changed while it was open, and asks about the new words", async () => {
    let change = () => {};
    let forms = 0;
    const built = await setup({
      elicit: () => {
        forms += 1;
        if (forms === 1) {
          change();
          return { action: "accept", content: { decision: "approve" } };
        }
        return { action: "cancel" };
      },
    });
    change = built.change;
    const result = await built.ask();
    expect(built.decisions).toEqual([]);
    expect(built.elicitations).toHaveLength(2);
    expect(String(built.elicitations[1]!["message"])).toContain("A different question");
    expect(result.structuredContent).toMatchObject({ status: "approval_required" });
  });

  it("sends a level that shows only a link to the approval page", async () => {
    const built = await setup({ asks: { show: "link" } });
    const result = await built.ask();
    expect(built.elicitations).toHaveLength(1);
    expect(built.elicitations[0]).toMatchObject({
      mode: "url",
      url: expect.stringMatching(
        /^https:\/\/gateway\.example\.com\/portal\/approval-link#[A-Za-z0-9_-]{22,}$/,
      ),
    });
    expect(built.decisions).toEqual([]);
    expect(result.structuredContent).toMatchObject({ status: "approval_required" });
    expect(JSON.stringify(built.elicitations)).not.toContain(HELD_ANSWER);
    expect(JSON.stringify(result)).not.toContain(HELD_ANSWER);
  });

  it("falls back to the page for a client that offers only URL elicitation", async () => {
    const built = await setup({ capabilities: { elicitation: { url: {} } } });
    await built.ask();
    expect(built.elicitations[0]).toMatchObject({ mode: "url" });
  });

  it("asks nothing of a client that declares no elicitation, and offers the card", async () => {
    const built = await setup({ capabilities: {} });
    const result = await built.ask();
    expect(built.elicitations).toHaveLength(0);
    expect(result.structuredContent).toMatchObject({ status: "approval_required" });
    // A 2026 client without elicitation or MCP Apps support is not offered the card either.
    expect(text(result)).not.toContain("show_approval");
  });

  it("offers a client that renders MCP Apps the card instead of a form", async () => {
    const built = await setup({
      capabilities: {
        elicitation: { form: {} },
        extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [APPROVAL_APP_MIME_TYPE] } },
      },
      elicit: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    const result = await built.ask();
    expect(built.elicitations).toHaveLength(0);
    const ticket = /approvalTicket "([A-Za-z0-9_-]+)"/.exec(text(result))?.[1];
    expect(ticket).toBeDefined();

    const shown = (await built.mcp.callTool({
      name: "show_approval",
      arguments: { approvalTicket: ticket },
    })) as {
      _meta?: Record<string, unknown>;
      content: Array<{ text: string }>;
      structuredContent?: unknown;
    };
    const card = shown._meta?.[APPROVAL_APP_META_KEY] as {
      ticket: string;
      decisionNonce: string;
      view: { revision: string; title: string; answerHeldInOmnesis: boolean };
      omnesisUrl: string;
    };
    expect(card.view).toMatchObject({
      title: "Share this answer with Research agent?",
      answerHeldInOmnesis: true,
    });
    expect(card.omnesisUrl).toContain(`/portal/audit/approvals/${APPROVAL_ID}`);
    // The card shows the answer it approves; the model's text and structured result carry neither it nor the nonce.
    expect(card).toMatchObject({ heldAnswer: HELD_ANSWER });
    const forModel = JSON.stringify({
      content: shown.content,
      structured: shown.structuredContent,
    });
    expect(forModel).not.toContain(HELD_ANSWER);
    expect(forModel).not.toContain(card.decisionNonce);
    expect(text(result)).not.toContain(HELD_ANSWER);

    // The ticket alone, as a model could send it, decides nothing.
    const forged = (await built.mcp.callTool({
      name: "decide_approval",
      arguments: {
        approvalTicket: ticket,
        decisionNonce: ticket,
        revision: card.view.revision,
        decision: "approve",
      },
    })) as { structuredContent?: Record<string, unknown> };
    expect(forged.structuredContent).toEqual({ outcome: "unavailable" });
    expect(built.decisions).toEqual([]);

    const decided = (await built.mcp.callTool({
      name: "decide_approval",
      arguments: {
        approvalTicket: ticket,
        decisionNonce: card.decisionNonce,
        revision: card.view.revision,
        decision: "approve",
      },
    })) as { structuredContent?: Record<string, unknown> };
    expect(decided.structuredContent).toEqual({ outcome: "resolved", status: "approved" });
    expect(built.decisions).toEqual([{ decision: "approve", authority: "mcp-app" }]);

    const state = (await built.mcp.callTool({
      name: "approval_state",
      arguments: { approvalTicket: ticket },
    })) as { structuredContent?: Record<string, unknown> };
    expect(state.structuredContent).toEqual({ status: "approved" });
  });

  it("gives the card every source with its logo, and the model none of them", async () => {
    const built = await setup({
      citations: CITATIONS,
      capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } },
    });
    const result = await built.ask();
    const ticket = /approvalTicket "([A-Za-z0-9_-]+)"/.exec(text(result))![1];
    const call = async (name: string) =>
      (await built.mcp.callTool({ name, arguments: { approvalTicket: ticket } })) as {
        _meta?: Record<string, unknown>;
        content: unknown;
        structuredContent?: unknown;
      };
    const shown = await call("show_approval");
    expect(shown._meta?.[APPROVAL_APP_META_KEY]).toMatchObject({
      heldSources: HELD_SOURCES,
      sourceIcons: { "invented-calendar": SOURCE_ICON },
    });
    for (const seen of [result, shown])
      expect(JSON.stringify([seen.content, seen.structuredContent])).not.toContain(
        "Dentist appointment",
      );
    // The logos travel once; the card keeps them across the states it polls.
    const state = (await call("approval_state"))._meta?.[APPROVAL_APP_META_KEY];
    expect(state).toMatchObject({ heldSources: HELD_SOURCES });
    expect(state).not.toHaveProperty("sourceIcons");
    built.decideInOmnesis("approved");
    expect((await call("approval_state"))._meta?.[APPROVAL_APP_META_KEY]).toMatchObject({
      heldAnswer: null,
      heldSources: [],
    });
  });

  it("shows the card's state after a decision made in Omnesis", async () => {
    const built = await setup({
      capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } },
    });
    const ticket = /approvalTicket "([A-Za-z0-9_-]+)"/.exec(text(await built.ask()))![1];
    built.decideInOmnesis("denied");
    const state = (await built.mcp.callTool({
      name: "approval_state",
      arguments: { approvalTicket: ticket },
    })) as { structuredContent?: Record<string, unknown> };
    expect(state.structuredContent).toEqual({ status: "denied" });
  });

  it("serves the card as an MCP App and marks the card-only tools", async () => {
    const built = await setup();
    const resource = await built.mcp.readResource({ uri: APPROVAL_APP_URI });
    // The address follows the card's content, and an address an older tool list named still opens.
    expect(APPROVAL_APP_URI).toMatch(/^ui:\/\/omnesis\/approval-[0-9a-f]{12}\.html$/);
    const older = await built.mcp.readResource({ uri: "ui://omnesis/approval-v1.html" });
    expect(older.contents[0]).toMatchObject({
      text: (resource.contents[0] as { text: string }).text,
    });
    expect(resource.contents[0]).toMatchObject({ mimeType: APPROVAL_APP_MIME_TYPE });
    expect(String((resource.contents[0] as { text: string }).text)).toContain("ui/initialize");
    const tools = (await built.mcp.listTools()).tools;
    const meta = (name: string) =>
      tools.find((tool) => tool.name === name)?._meta as Record<string, unknown>;
    expect(meta("show_approval")).toMatchObject({ ui: { resourceUri: APPROVAL_APP_URI } });
    expect(meta("decide_approval")).toMatchObject({ ui: { visibility: ["app"] } });
    expect(meta("approval_state")).toMatchObject({ ui: { visibility: ["app"] } });
  });

  it("refuses a ticket this connection was never given", async () => {
    const built = await setup();
    const result = (await built.mcp.callTool({
      name: "show_approval",
      arguments: { approvalTicket: "A".repeat(32) },
    })) as { isError?: boolean };
    expect(result.isError).toBe(true);
  });

  it("reads the request again rather than repeating it when the level stopped allowing in-chat approvals", async () => {
    let allowed = true;
    const built = await setup({
      allowed: () => allowed,
      elicit: () => {
        allowed = false;
        return { action: "accept", content: { decision: "approve" } };
      },
    });
    const result = await built.ask();
    expect(built.decisions).toEqual([]);
    expect(built.client.submit).toHaveBeenCalledTimes(1);
    expect(built.client.getTask).toHaveBeenCalledWith(TASK_ID, expect.anything());
    expect(result.structuredContent).toMatchObject({ status: "approval_required" });
  });

  it("keeps the card's nonce from a 2026 client that has not said it renders MCP Apps", async () => {
    const built = await setup({ capabilities: { elicitation: { form: {} } } });
    await built.ask();
    const approval = (await built.service.forAnswer("grant-fictional", APPROVAL_ID))!;
    const shown = (await built.mcp.callTool({
      name: "show_approval",
      arguments: { approvalTicket: approval.ticket },
    })) as { _meta?: Record<string, unknown> };
    expect(shown._meta?.[APPROVAL_APP_META_KEY]).toMatchObject({
      decisionNonce: null,
      heldAnswer: null,
    });
    const decided = (await built.mcp.callTool({
      name: "decide_approval",
      arguments: {
        approvalTicket: approval.ticket,
        decisionNonce: approval.decisionNonce,
        revision: approval.view.revision,
        decision: "approve",
      },
    })) as { isError?: boolean };
    expect(decided.isError).toBe(true);
    expect(built.decisions).toEqual([]);
  });

  it("gives a level that shows only a link a card that opens the page and cannot decide", async () => {
    const built = await setup({
      asks: { show: "link" },
      capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } },
    });
    const ticket = /approvalTicket "([A-Za-z0-9_-]+)"/.exec(text(await built.ask()))![1];
    const shown = (await built.mcp.callTool({
      name: "show_approval",
      arguments: { approvalTicket: ticket },
    })) as { _meta?: Record<string, unknown> };
    expect(shown._meta?.[APPROVAL_APP_META_KEY]).toMatchObject({
      decisionNonce: null,
      heldAnswer: null,
      heldSources: [],
      linkUrl: expect.stringContaining("/portal/approval-link#"),
    });
    const tools = (await built.mcp.listTools()).tools.map((tool) => tool.name);
    expect(tools).not.toContain("decide_approval");
  });

  it("offers a 2025 client the card, since it cannot be asked mid-call", async () => {
    const built = await setup({ protocol: "2025-11-25" });
    const result = await built.ask();
    expect(result.structuredContent).toMatchObject({ status: "approval_required" });
    expect(text(result)).toContain("show_approval");
  });
});
