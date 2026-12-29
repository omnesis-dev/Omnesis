// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer } from "node:http";
import { linkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = process.env.OMNESIS_GUI_FIXTURE_ROOT;
if (!root) throw new Error("An owned fixture directory is required");
const clients = new Set();
let sends = 0,
  cancels = 0,
  creates = 0,
  documentReads = 0,
  historyRequests = 0,
  unauthorized = 0,
  eventRefusals = 0,
  sequence = 0;
// Whether the scripted gateway has a usable answer model; without one it refuses the event stream.
let agentEnabled = true;
// Whether the event stream can be opened at all; while closed, connections fail as an unreachable gateway does.
let streamsOpen = true;
let streamRefusals = 0;
// Every event emitted, so a stream that connects with Last-Event-ID receives what it missed, as the gateway's
// replay buffer gives it.
const emitted = [];
// The Last-Event-ID each stream connection sent, in order ("" when it sent none).
const resumeIds = [];
// "kept", "released" once the session was let go of but can be resumed, or "deleted".
let conversation = "kept";
const messages = [];
let partial = "";
let busy = false,
  lastTurnFailure = null;
const reference = {
  documentId: "fictional-document",
  sourceType: "example",
  sourceId: "example:notes",
  title: "Fictional project outline",
  snippet: "The outline separates confirmed decisions from questions for the planning session.",
  url: "https://example.com/fictional-evidence",
  unitName: "notes",
  ts: Date.parse("2026-01-01T12:00:00Z"),
};
// Further invented documents the scripted search finds alongside the cited one.
const related = [
  {
    documentId: "fictional-agenda",
    sourceType: "example",
    sourceId: "example:mail",
    title: "Planning session agenda",
    snippet: "Maya Reeves proposed a short review before the wider group sees the draft.",
    ts: Date.parse("2026-01-02T09:30:00Z"),
  },
  {
    documentId: "fictional-schedule",
    sourceType: "example",
    sourceId: "example:calendar",
    title: "Draft review · Thursday",
    snippet: "A 30-minute review with the project group.",
    ts: Date.parse("2026-01-03T15:00:00Z"),
  },
];
// The search each answer runs before it writes, as the transcript stores it.
const searchStep = (turn) => [
  {
    role: "assistant",
    parts: [
      {
        kind: "thinking",
        text: "Looking for the project outline and anything about its next step.",
      },
      {
        kind: "tool_use",
        toolCallId: `search-${turn}`,
        tool: "search_documents",
        args: { query: "fictional project outline" },
      },
    ],
  },
  {
    role: "user",
    parts: [
      {
        kind: "tool_result",
        toolCallId: `search-${turn}`,
        result: {
          kind: "search.results",
          query: "fictional project outline",
          durationMs: 42,
          results: [reference, ...related],
        },
      },
    ],
  },
];
const emit = (type, payload) => {
  const id = ++sequence;
  const frame = `id: ${id}\ndata: ${JSON.stringify({ type, payload })}\n\n`;
  emitted.push({ id, frame });
  for (const client of clients) client.write(frame);
};
// The rest of the first answer, streamed when the test completes it and saved exactly as shown.
const completion =
  " This is the saved answer.\n\n## What matters\n\n- The **fictional project** is ready for review.\n- Its next step is a short planning session.\n\n[Read the source](https://example.com/fictional-evidence)\n\n## A practical next step\n\nThe outline separates the decisions that are ready from the questions that still need a conversation. Start by reviewing the proposed schedule, then agree who will write the first draft. The notes do not record a final deadline, so it would be better to confirm one than assume it is fixed.\n\nThe [planning note](https://example.org/fictional-plan) also suggests keeping the initial review small. A short session can settle the remaining choices before the wider group sees the draft.\n\n```text\nExample reference: PROJECT-42\n```";
function completeAnswer() {
  partial += completion;
  emit("agent.text.delta", {
    sessionId: "fixture-session",
    messageId: `assistant-${sends}`,
    delta: completion,
  });
  finish("end_turn");
}
const directAnswer = process.argv.includes("--complete-answer");
function finish(reason) {
  if (!busy) return;
  busy = false;
  lastTurnFailure =
    reason === "canceled"
      ? {
          code: "canceled",
          message: "The response was stopped.",
          retryable: true,
          backend: "fixture",
          model: "fictional-scripted",
        }
      : null;
  if (!directAnswer) messages.push(...searchStep(sends));
  if (!directAnswer && reason === "end_turn") {
    const quote =
      "The outline separates confirmed decisions from questions for the planning session.";
    emit("agent.tool.start", {
      sessionId: "fixture-session",
      messageId: `assistant-${sends}`,
      toolCallId: "citation-one",
      tool: "annotate",
      args: { documentId: reference.documentId, quote },
    });
    emit("agent.tool.result", {
      sessionId: "fixture-session",
      messageId: `assistant-${sends}`,
      toolCallId: "citation-one",
      result: {
        kind: "annotate.recorded",
        documentId: reference.documentId,
        ref: reference,
        quote,
      },
      durationMs: 3,
    });
    messages.push(
      {
        role: "assistant",
        parts: [
          {
            kind: "tool_use",
            toolCallId: "citation-one",
            tool: "annotate",
            args: { documentId: reference.documentId, quote },
          },
        ],
      },
      {
        role: "user",
        parts: [
          {
            kind: "tool_result",
            toolCallId: "citation-one",
            result: {
              kind: "annotate.recorded",
              documentId: reference.documentId,
              ref: reference,
              quote,
            },
          },
        ],
      },
    );
    emit("agent.citation", {
      sessionId: "fixture-session",
      messageId: `assistant-${sends}`,
      toolCallId: "citation-one",
      ref: reference,
      quote: "The outline separates confirmed decisions from questions for the planning session.",
    });
  }
  messages.push({ role: "assistant", parts: [{ kind: "text", text: partial }] });
  emit("agent.message.end", {
    sessionId: "fixture-session",
    messageId: `assistant-${sends}`,
    stopReason: reason,
  });
}
// An invented library where three people and three calendar documents link to each other in a
// ring, so a reader can go person → document → person → … with each page's controls unique.
const libraryPeople = {
  "person-maya": { name: "Maya Reeves", documents: ["doc-review"] },
  "person-jamie": { name: "Jamie Lopez", documents: ["doc-planning"] },
  "person-sarah": { name: "Sarah Mendez", documents: ["doc-retro"] },
};
const libraryDocuments = {
  "doc-review": {
    title: "Draft review with Jamie",
    people: [
      ["person-maya", "organizer"],
      ["person-jamie", "attendee"],
    ],
  },
  "doc-planning": {
    title: "Planning call with Sarah",
    people: [
      ["person-jamie", "organizer"],
      ["person-sarah", "attendee"],
    ],
  },
  "doc-retro": {
    title: "Retrospective with Maya",
    people: [
      ["person-sarah", "organizer"],
      ["person-maya", "attendee"],
    ],
  },
};
const personMention = ([id, role]) => ({
  personId: id,
  canonicalName: libraryPeople[id].name,
  role,
  isSelf: false,
  aliases: [],
});
function libraryResponse(path, method, body) {
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  if (method === "GET" && parts[0] === "people" && parts.length === 1)
    return {
      value: {
        items: Object.entries(libraryPeople).map(([id, person]) => ({
          id,
          canonicalName: person.name,
          source: "auto",
          isSelf: false,
          aliasCount: 1,
          documentCount: person.documents.length,
          lastSeen: "2026-11-05T10:00:00Z",
          sourceIds: ["example:calendar"],
        })),
        pageInfo: { hasMore: false, limit: 60 },
      },
    };
  if (method === "GET" && parts[0] === "people" && parts[1] === "stats")
    return {
      value: {
        totalPeople: 3,
        totalAliases: 3,
        totalLinks: 6,
        selfDetected: false,
        pendingMergeCandidates: 0,
        mergeRules: 0,
      },
    };
  const person = parts[0] === "people" ? libraryPeople[parts[1]] : undefined;
  if (method === "GET" && person && parts.length === 2)
    return {
      value: {
        id: parts[1],
        canonicalName: person.name,
        source: "auto",
        isSelf: false,
        firstSeen: "2025-03-01T09:00:00Z",
        lastSeen: "2026-11-05T10:00:00Z",
        aliases: [
          {
            id: `${parts[1]}-alias`,
            aliasType: "email",
            alias: `${parts[1].slice(7)}@example.com`,
            sourceId: "example:calendar",
          },
        ],
      },
    };
  if (method === "GET" && person && parts[2] === "documents")
    return {
      value: {
        items: person.documents.map((id) => ({ id, roles: ["attendee"] })),
        pageInfo: { hasMore: false, limit: 30 },
      },
    };
  if (method === "POST" && path === "/documents/bulk") {
    const ids = JSON.parse(body || "{}").ids ?? [];
    const docs = {};
    for (const id of ids)
      if (libraryDocuments[id])
        docs[id] = { title: libraryDocuments[id].title, source_id: "example:calendar" };
    return { value: { docs } };
  }
  const document = parts[0] === "documents" ? libraryDocuments[parts[1]] : undefined;
  if (method === "GET" && document && parts.length === 2)
    return {
      document: true,
      value: {
        id: parts[1],
        provider_id: "example",
        source_id: "example:calendar",
        external_id: parts[1],
        title: document.title,
        content: `## ${document.title}\n\nA short invented calendar event that links the two people who attend it.`,
        content_hash: `${parts[1]}-hash`,
        metadata: {},
        source_created_at: "2026-11-05T10:00:00Z",
      },
    };
  if (method === "GET" && document && parts[2] === "people")
    return { value: { people: document.people.map(personMention) } };
  if (method === "GET" && document && parts[2] === "attachments")
    return { value: { attachments: [] } };
  return undefined;
}
const server = createServer(async (request, response) => {
  if (request.headers.authorization !== "Bearer gui-fixture-token") {
    unauthorized++;
    response.writeHead(401);
    response.end();
    return;
  }
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 16384) {
      response.writeHead(413);
      response.end();
      return;
    }
  }
  const path = new URL(request.url, "http://127.0.0.1").pathname;
  const json = (value) => {
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
  };
  if (path === "/fixture-status")
    return json({
      sends,
      cancels,
      creates,
      documentReads,
      historyRequests,
      unauthorized,
      eventRefusals,
      streamRefusals,
      resumeIds,
      streams: clients.size,
      messages,
    });
  if (path === "/documents/fictional-document") {
    documentReads++;
    return json({
      id: "fictional-document",
      provider_id: "example",
      source_id: "example:notes",
      external_id: "fictional-note",
      title: reference.title,
      content:
        "## Original project note\n\nThis is the full indexed document, read through the authenticated library connection. The planning session will confirm the schedule and the first draft owner.",
      content_hash: "fixture-content-hash",
      metadata: {},
      source_created_at: "2026-01-01T12:00:00Z",
    });
  }
  const libraryRoute = libraryResponse(path, request.method, body);
  if (libraryRoute) {
    if (libraryRoute.document) documentReads++;
    return json(libraryRoute.value);
  }
  if (path === "/search" && request.method === "POST")
    return json({
      results: [
        {
          documentId: reference.documentId,
          sourceId: reference.sourceId,
          documentType: "note",
          title: reference.title,
          sourceCreatedAt: "2026-01-01T12:00:00Z",
          chunkText:
            "The outline separates confirmed decisions from open questions. This is only a preview; read the complete indexed document for the full context.",
          score: 1,
        },
      ],
    });
  if (path === "/fixture-streams" && request.method === "POST") {
    streamsOpen = JSON.parse(body || "{}").open === true;
    return json({ open: streamsOpen });
  }
  // Ends every open stream the way the gateway does when a newly chosen model replaces the service behind it.
  if (path === "/fixture-end-streams" && request.method === "POST") {
    for (const client of clients) client.end();
    return json({ ended: true });
  }
  if (path === "/fixture-agent" && request.method === "POST") {
    agentEnabled = JSON.parse(body || "{}").enabled === true;
    return json({ enabled: agentEnabled });
  }
  if (path === "/fixture-conversation" && request.method === "POST") {
    conversation = JSON.parse(body || "{}").state;
    return json({ state: conversation });
  }
  if (path === "/agent/model")
    return json({
      providerId: "fixture",
      providerLabel: "Scripted provider",
      modelName: "Fictional model",
      available: agentEnabled,
      configured: agentEnabled,
    });
  if (path === "/agent/conversations") {
    historyRequests++;
    return json({
      conversations: messages.length
        ? [
            {
              id: "fixture-conversation",
              title: "Fictional conversation",
              model: "fictional-scripted",
              backend: "fixture",
              createdAt: "2026-01-01T12:00:00Z",
              updatedAt: "2026-01-01T12:00:00Z",
              messageCount: messages.length,
              pinned: false,
              unread: false,
            },
          ]
        : [],
      nextCursor: null,
    });
  }
  if (path === "/fixture-complete" && request.method === "POST") {
    completeAnswer();
    return json({ completed: true });
  }
  if (path === "/agent/events" && !agentEnabled) {
    eventRefusals++;
    response.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify({ error: "SERVICE_UNAVAILABLE", message: "Agent disabled." }));
    return;
  }
  if (path === "/agent/events" && !streamsOpen) {
    streamRefusals++;
    response.writeHead(502);
    response.end();
    return;
  }
  if (path === "/agent/events") {
    const resume = request.headers["last-event-id"] ?? "";
    resumeIds.push(resume);
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    response.write(": ready\n\n");
    if (resume !== "") {
      for (const { id, frame } of emitted) if (id > Number(resume)) response.write(frame);
    }
    clients.add(response);
    response.on("close", () => clients.delete(response));
    return;
  }
  if (path === "/agent/sessions" && request.method === "POST") {
    const params = JSON.parse(body || "{}");
    if (params.resumeFromId != null && params.resumeFromId !== "fixture-conversation") {
      response.writeHead(400);
      response.end();
      return;
    }
    if (params.resumeFromId != null && conversation === "deleted") {
      response.writeHead(404);
      response.end();
      return;
    }
    conversation = "kept";
    creates++;
    return json({
      sessionId: "fixture-session",
      conversationId: "fixture-conversation",
      model: "fictional-scripted",
      backend: "fixture",
      title: "Fictional conversation",
      busy,
      lastTurnFailure,
      eventCursor: sequence,
      messages:
        busy && partial
          ? [
              ...messages,
              ...searchStep(sends),
              { role: "assistant", parts: [{ kind: "text", text: partial }] },
            ]
          : messages,
    });
  }
  if (path === "/agent/sessions/fixture-session/messages" && request.method === "POST") {
    if (conversation !== "kept") {
      response.writeHead(404);
      response.end();
      return;
    }
    const { text } = JSON.parse(body);
    if (typeof text !== "string" || !text) {
      response.writeHead(400);
      response.end();
      return;
    }
    sends++;
    busy = true;
    partial = "";
    messages.push({ role: "user", parts: [{ kind: "text", text }] });
    json({ messageId: `assistant-${sends}`, userMessageId: `user-${sends}` });
    setTimeout(() => {
      emit("agent.user.message", {
        sessionId: "fixture-session",
        userMessageId: `user-${sends}`,
        text,
      });
      emit("agent.message.start", {
        sessionId: "fixture-session",
        messageId: `assistant-${sends}`,
      });
      const live = { sessionId: "fixture-session", messageId: `assistant-${sends}` };
      // The keyboard test exercises submission and completion without a tool
      // presentation holding back the text. The Ask flow streams the full search.
      if (directAnswer) {
        partial = "The fictional project is ready. Example reference: PROJECT-42";
        emit("agent.text.delta", { ...live, delta: partial });
        finish("end_turn");
        return;
      }
      emit("agent.thinking.delta", {
        ...live,
        delta: "Looking for the project outline and anything about its next step.",
      });
      emit("agent.tool.input_start", {
        ...live,
        toolCallId: `search-${sends}`,
        tool: "search_documents",
      });
      emit("agent.tool.start", {
        ...live,
        toolCallId: `search-${sends}`,
        tool: "search_documents",
        args: { query: "fictional project outline" },
      });
      emit("agent.tool.result", {
        ...live,
        toolCallId: `search-${sends}`,
        result: {
          kind: "search.results",
          query: "fictional project outline",
          durationMs: 42,
          results: [reference, ...related],
        },
        durationMs: 42,
      });
      partial = sends === 1 ? "The fictional" : "Another fictional";
      emit("agent.text.delta", {
        sessionId: "fixture-session",
        messageId: `assistant-${sends}`,
        delta: partial,
      });
    }, 20);
    return;
  }
  if (path === "/agent/sessions/fixture-session/cancel" && request.method === "POST") {
    cancels++;
    finish("canceled");
    return json({ ok: true });
  }
  // An empty library: the Sources page loads and offers to add the first source.
  if (path === "/admin/sources") return json({ items: [], pendingRemovals: [] });
  if (path === "/admin/devices") return json({ items: [] });
  if (path === "/admin/source-descriptors") return json({ items: [] });
  response.writeHead(404);
  response.end();
});
server.listen(0, "127.0.0.1", () => {
  const pending = join(root, "endpoint.pending");
  writeFileSync(pending, JSON.stringify({ port: server.address().port }), {
    mode: 0o600,
    flag: "wx",
  });
  // Publish complete bytes atomically, without replacing an existing endpoint.
  linkSync(pending, join(root, "endpoint.json"));
  unlinkSync(pending);
});
process.on("SIGTERM", () => {
  for (const client of clients) client.end();
  server.closeAllConnections();
  server.close(() => process.exit(0));
});
