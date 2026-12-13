// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  ANNOUNCED_LIMIT,
  ANSWER_STATUS_TOOL,
  collectedAnswerTask,
  markAnswerCollected,
  SESSION_RETENTION_MS,
  applyHelperLine,
  emptyDelivery,
  helperConfig,
  isTicketTool,
  markAnnounced,
  mcpUrlFrom,
  moreStatusesLine,
  parseHelperLine,
  parseSessionDelivery,
  promptFor,
  splitLines,
  staleSessionKeys,
  stateText,
  statusLine,
  statusSummary,
  TERMINAL_STATUS_MS,
  ticketFromResult,
  visibleStatuses,
  watchIdFromCreateResult,
  withTicket,
} from "../../../plugins/omnesis-claude/hooks/watch-delivery.ts";

const NOW = 1_800_000_000_000;
const TICKET = `omtk_${"A".repeat(43)}`;
const OTHER_TICKET = `omtk_${"B".repeat(43)}`;

const issued = {
  watchId: "watch-1",
  ticket: TICKET,
  cursor: "c1_1_0",
  resource: "https://gateway.example.com/mcp",
  event: "omnesis.watch.fired",
};

function streaming() {
  return withTicket(emptyDelivery(NOW), issued, NOW).state;
}

function firing(firingId, cursor = "c1_2_0") {
  return { type: "event", watchId: "watch-1", firingId, label: "new mail", cursor, test: false };
}

describe("getting a delivery ticket", () => {
  it("asks only after the plugin's own create_watch", () => {
    expect(isTicketTool("mcp__plugin_omnesis_omnesis__create_watch")).toBe(true);
    expect(isTicketTool("mcp__plugin_omnesis_omnesis__get_watch")).toBe(false);
    expect(isTicketTool("mcp__plugin_omnesis_omnesis__get_watch_ticket")).toBe(false);
    // Another MCP server's tool of the same name never makes the plugin ask.
    expect(isTicketTool("mcp__northstar__create_watch")).toBe(false);
    expect(isTicketTool("mcp__plugin_other_omnesis__create_watch")).toBe(false);
    expect(isTicketTool("mcp__omnesis__create_watch")).toBe(false);
    expect(isTicketTool("create_watch")).toBe(false);
  });

  it("reads the new watch's id from create_watch's content blocks or structured content", () => {
    const text = (value) => [{ type: "text", text: value }];
    expect(
      watchIdFromCreateResult(
        text("Watch w_01fictional (new mail) is active. Its push stream is opened by the plugin."),
      ),
    ).toBe("w_01fictional");
    expect(
      watchIdFromCreateResult({ content: text("Watch w_2 (A parcel ships.) is paused.") }),
    ).toBe("w_2");
    expect(
      watchIdFromCreateResult({
        content: [],
        structuredContent: { watchId: "w_3", status: "active" },
      }),
    ).toBe("w_3");
  });

  it("reads no watch from a compiling answer or a refusal", () => {
    expect(
      watchIdFromCreateResult([
        {
          type: "text",
          text: "Omnesis is still compiling this watch. Call create_watch again with the same requestId and condition in about a minute to get it.",
        },
      ]),
    ).toBeNull();
    expect(
      watchIdFromCreateResult({
        content: [],
        structuredContent: { status: "compiling", requestId: "request-1" },
      }),
    ).toBeNull();
    expect(
      watchIdFromCreateResult({
        isError: true,
        content: [{ type: "text", text: "Watch w_4 (x) is active." }],
      }),
    ).toBeNull();
    expect(
      watchIdFromCreateResult([
        { type: "text", text: "That condition could not be turned into a watch." },
      ]),
    ).toBeNull();
    expect(watchIdFromCreateResult(undefined)).toBeNull();
  });

  it("reads the ticket from get_watch_ticket's structured content, or else its JSON text", () => {
    const expected = {
      watchId: "watch-1",
      ticket: TICKET,
      cursor: "c1_1_0",
      resource: "https://gateway.example.com/mcp",
    };
    expect(
      ticketFromResult({ content: [], isError: false, structuredContent: issued }, "watch-1"),
    ).toEqual(expected);
    expect(
      ticketFromResult(
        { content: [{ type: "text", text: JSON.stringify(issued) }], isError: false },
        "watch-1",
      ),
    ).toEqual(expected);
  });

  it("takes no ticket from a refusal, another event, another watch or a malformed answer", () => {
    expect(
      ticketFromResult(
        {
          content: [{ type: "text", text: "No watch with that id belongs to this connection." }],
          isError: true,
        },
        "watch-1",
      ),
    ).toBeNull();
    expect(
      ticketFromResult(
        { content: [], structuredContent: { ...issued, event: "another.event" } },
        "watch-1",
      ),
    ).toBeNull();
    expect(ticketFromResult({ content: [], structuredContent: issued }, "watch-2")).toBeNull();
    expect(
      ticketFromResult({ content: [], structuredContent: { watchId: "watch-1" } }, "watch-1"),
    ).toBeNull();
    expect(
      ticketFromResult({ content: [{ type: "text", text: "not json" }] }, "watch-1"),
    ).toBeNull();
    expect(ticketFromResult(undefined, "watch-1")).toBeNull();
  });
});

describe("keeping tickets", () => {
  it("starts a new watch's stream where its ticket says", () => {
    const { state, changed } = withTicket(emptyDelivery(NOW), issued, NOW);
    expect(changed).toBe(true);
    expect(state.streams["watch-1"]).toEqual({
      watchId: "watch-1",
      ticket: TICKET,
      cursor: "c1_1_0",
      stopped: null,
      resource: issued.resource,
    });
    expect(withTicket(state, issued, NOW + 1).changed).toBe(false);
  });

  it("keeps a streamed watch's position when a newer ticket arrives", () => {
    const read = applyHelperLine(streaming(), firing("firing-1", "c1_5_0"), NOW);
    const { state, changed } = withTicket(
      read,
      { ...issued, ticket: OTHER_TICKET, cursor: "c1_9_0" },
      NOW,
    );
    expect(changed).toBe(true);
    expect(state.streams["watch-1"]).toMatchObject({ ticket: OTHER_TICKET, cursor: "c1_5_0" });
  });

  it("does not bind queued notices to a different gateway reusing the watch id", () => {
    const read = applyHelperLine(streaming(), firing("firing-1", "c1_5_0"), NOW);
    const rebound = withTicket(
      read,
      { ...issued, ticket: OTHER_TICKET, resource: issued.resource + "?team=other" },
      NOW,
    );
    expect(rebound.state.pending).toEqual([]);
    expect(rebound.state.statuses["watch-1"]).toBeUndefined();
    expect(rebound.state.streams["watch-1"].cursor).toBe(issued.cursor);
  });

  it("keeps a stopped stream stopped when the same ticket is seen again", () => {
    const stopped = applyHelperLine(
      streaming(),
      { type: "stopped", watchId: "watch-1", reason: "ticket_refused" },
      NOW,
    );
    const again = withTicket(stopped, issued, NOW + 1);
    expect(again.changed).toBe(false);
    expect(again.state.streams["watch-1"]?.stopped).toBe("ticket_refused");
    expect(helperConfig(again.state, "https://gateway.example.com/mcp").streams).toEqual([]);
  });

  it("gives a stopped stream another chance with a new ticket, and leaves it out until then", () => {
    const stopped = applyHelperLine(
      streaming(),
      { type: "stopped", watchId: "watch-1", reason: "ticket_refused" },
      NOW,
    );
    expect(helperConfig(stopped, "https://gateway.example.com/mcp").streams).toEqual([]);
    const renewed = withTicket(stopped, { ...issued, ticket: OTHER_TICKET, cursor: "" }, NOW);
    expect(helperConfig(renewed.state, "https://gateway.example.com/mcp")).toEqual({
      url: "https://gateway.example.com/mcp",
      streams: [
        { watchId: "watch-1", ticket: OTHER_TICKET, cursor: "c1_1_0", resource: issued.resource },
      ],
    });
  });
});

describe("firings from the helper", () => {
  it("queues a firing once, however often a resumed stream brings it", () => {
    let state = applyHelperLine(streaming(), firing("firing-1"), NOW);
    state = applyHelperLine(state, firing("firing-1"), NOW);
    expect(state.pending).toEqual([
      { firingId: "firing-1", watchId: "watch-1", label: "new mail" },
    ]);
    state = markAnnounced(state, ["firing-1"], NOW);
    expect(state.pending).toEqual([]);
    state = applyHelperLine(state, firing("firing-1", "c1_3_0"), NOW);
    expect(state.pending).toEqual([]);
    expect(state.streams["watch-1"].cursor).toBe("c1_3_0");
  });

  it("moves the cursor past a delivery test without queueing it", () => {
    const state = applyHelperLine(streaming(), { ...firing("test-1"), test: true }, NOW);
    expect(state.pending).toEqual([]);
    expect(state.streams["watch-1"].cursor).toBe("c1_2_0");
  });

  it("remembers a bounded number of announced firings", () => {
    const ids = Array.from({ length: ANNOUNCED_LIMIT + 5 }, (_, index) => `firing-${index}`);
    const state = markAnnounced(streaming(), ids, NOW);
    expect(state.announced).toHaveLength(ANNOUNCED_LIMIT);
    expect(state.announced.at(-1)).toBe(`firing-${ANNOUNCED_LIMIT + 4}`);
  });

  it("reads the helper's lines and skips what it does not know", () => {
    expect(parseHelperLine(JSON.stringify(firing("firing-1")))).toEqual(firing("firing-1"));
    expect(parseHelperLine('{"type":"cursor","watchId":"watch-1","cursor":null}')).toEqual({
      type: "cursor",
      watchId: "watch-1",
      cursor: null,
    });
    expect(parseHelperLine('{"type":"later"}')).toBeNull();
    expect(parseHelperLine("not json")).toBeNull();
    expect(splitLines("", '{"a":1}\n{"b"')).toEqual({ lines: ['{"a":1}'], rest: '{"b"' });
    expect(splitLines('{"b"', ":2}\n")).toEqual({ lines: ['{"b":2}'], rest: "" });
  });
});

describe("the prompt", () => {
  it("names one firing and how to ask about it", () => {
    expect(promptFor([{ firingId: "firing-1", watchId: "watch-1", label: "new mail" }])).toBe(
      "Watch new mail fired (firing firing-1); ask Omnesis about it with ask_omnesis firingId=firing-1",
    );
  });

  it("puts several firings in one prompt, each label on one line", () => {
    const text = promptFor([
      { firingId: "firing-1", watchId: "watch-1", label: "new mail" },
      { firingId: "firing-2", watchId: "watch-2", label: "invoice\nfrom the bookshop" },
    ]);
    expect(text.split("\n")).toEqual([
      "2 Omnesis watch updates arrived while this session was not reading them:",
      "- Watch new mail fired (firing firing-1); ask Omnesis about it with ask_omnesis firingId=firing-1",
      "- Watch invoice from the bookshop fired (firing firing-2); ask Omnesis about it with ask_omnesis firingId=firing-2",
    ]);
  });
});

describe("the session record", () => {
  it("reads back what it stored, and an empty record from anything else", () => {
    const state = applyHelperLine(streaming(), firing("firing-1"), NOW);
    expect(parseSessionDelivery(JSON.parse(JSON.stringify(state)), NOW)).toEqual(state);
    expect(parseSessionDelivery("garbage", NOW)).toEqual(emptyDelivery(NOW));
    expect(
      parseSessionDelivery({ streams: { "watch-1": { cursor: "c" } }, pending: [{}] }, NOW),
    ).toEqual(emptyDelivery(NOW));
  });

  it("lets go of sessions nobody touched within the retention", () => {
    expect(
      staleSessionKeys(
        [
          { key: "session:recent", value: { updatedAt: NOW - 1_000 } },
          { key: "session:old", value: { updatedAt: NOW - SESSION_RETENTION_MS - 1 } },
          { key: "session:broken", value: "garbage" },
          { key: "other", value: {} },
        ],
        NOW,
      ),
    ).toEqual(["session:old", "session:broken"]);
  });
});

describe("the configured MCP URL", () => {
  it("accepts HTTPS, and plain HTTP to this machine alone", () => {
    expect(mcpUrlFrom({ omnesis_mcp_url: "https://gateway.example.com/mcp" })).toBe(
      "https://gateway.example.com/mcp",
    );
    expect(mcpUrlFrom({ omnesis_mcp_url: "http://127.0.0.1:17600/mcp" })).toBe(
      "http://127.0.0.1:17600/mcp",
    );
    expect(mcpUrlFrom({ omnesis_mcp_url: "http://gateway.example.com/mcp" })).toBeNull();
    expect(mcpUrlFrom({ omnesis_mcp_url: "https://user:pw@gateway.example.com/mcp" })).toBeNull();
    expect(mcpUrlFrom({})).toBeNull();
  });
});

describe("watch lifecycle delivery", () => {
  it("reads structured JSON content as Claude Code tool.call presents it, including slow compilation", () => {
    const payload = { watchId: "watch-slow", status: "compiling", requestId: "fictional-slow" };
    for (const value of [
      payload,
      JSON.stringify(payload),
      [{ type: "text", text: JSON.stringify(payload) }],
      { content: [{ type: "text", text: JSON.stringify(payload) }] },
      { structuredContent: payload },
      { result: { structuredContent: payload } },
    ]) {
      expect(watchIdFromCreateResult(value)).toBe("watch-slow");
    }
    expect(watchIdFromCreateResult({ isError: true, structuredContent: payload })).toBeNull();
    expect(
      watchIdFromCreateResult({
        content: [{ type: "text", text: '{"isError":true,"watchId":"other"}' }],
      }),
    ).toBeNull();
  });

  it("keeps progress and approval in zero-token state and wakes only on a refusal or denial", () => {
    let state = streaming();
    for (const phase of ["compiling", "compiled", "awaiting_approval", "approved"]) {
      const line = parseHelperLine(
        JSON.stringify({
          type: "lifecycle",
          watchId: "watch-1",
          state: phase,
          eventId: `event-${phase}`,
          label: "Planning memo",
          cursor: `cursor-${phase}`,
        }),
      );
      state = applyHelperLine(state, line, NOW);
      expect(state.pending).toEqual([]);
      expect(state.statuses["watch-1"].state).toBe(phase);
    }
    const denied = parseHelperLine(
      JSON.stringify({
        type: "lifecycle",
        watchId: "watch-1",
        state: "denied",
        eventId: "event-denied",
        label: "Planning memo",
        reason: "The owner declined this watch.",
        cursor: "cursor-denied",
      }),
    );
    state = applyHelperLine(state, denied, NOW);
    state = applyHelperLine(state, denied, NOW);
    expect(state.pending).toHaveLength(1);
    expect(promptFor(state.pending)).toContain("was denied");
    expect(promptFor(state.pending)).not.toContain("ask_omnesis firingId");
    const resumed = parseSessionDelivery(JSON.parse(JSON.stringify(state)), NOW);
    expect(resumed.pending[0].state).toBe("denied");
    expect(resumed.statuses["watch-1"].state).toBe("denied");
  });
});

describe("watch status line", () => {
  const lifecycle = (watchId, state, extra = {}) =>
    parseHelperLine(
      JSON.stringify({
        type: "lifecycle",
        watchId,
        state,
        eventId: `event-${watchId}-${state}`,
        label: `Watch ${watchId}`,
        cursor: `cursor-${watchId}-${state}`,
        ...extra,
      }),
    );
  const fired = (watchId, firingId) =>
    parseHelperLine(
      JSON.stringify({
        type: "event",
        watchId,
        firingId,
        label: `Watch ${watchId}`,
        cursor: `cursor-${firingId}`,
        test: false,
      }),
    );
  const at = () => "10:42";

  it("orders watches by their latest change, not by when the session first saw them", () => {
    let state = emptyDelivery(NOW);
    state = applyHelperLine(state, lifecycle("a", "approved"), NOW);
    state = applyHelperLine(state, lifecycle("b", "approved"), NOW + 1);
    state = applyHelperLine(state, lifecycle("c", "approved"), NOW + 2);
    state = applyHelperLine(state, lifecycle("d", "approved"), NOW + 3);
    state = applyHelperLine(state, lifecycle("a", "paused"), NOW + 4);
    expect(visibleStatuses(state, NOW + 5).map(([id]) => id)).toEqual(["a", "d", "c"]);
  });

  it("counts the watches the status line leaves out, and points to them all", () => {
    let state = emptyDelivery(NOW);
    for (const [index, id] of ["a", "b", "c"].entries())
      state = applyHelperLine(state, lifecycle(id, "approved"), NOW + index);
    expect(moreStatusesLine(state, NOW + 5, "https://gateway.example.com")).toBeNull();
    state = applyHelperLine(state, lifecycle("d", "approved"), NOW + 3);
    expect(moreStatusesLine(state, NOW + 5, "https://gateway.example.com")).toBe(
      "Omnesis: +1 more watch — Open https://gateway.example.com/portal/watches",
    );
    state = applyHelperLine(state, lifecycle("e", "denied"), NOW + 4);
    expect(moreStatusesLine(state, NOW + 5, null)).toBe("Omnesis: +2 more watches");
    // A watch that ended long ago is forgotten, and no longer counted.
    expect(moreStatusesLine(state, NOW + 4 + TERMINAL_STATUS_MS, null)).toBe(
      "Omnesis: +1 more watch",
    );
  });

  it("keeps a removed watch's label when its last transition carries none", () => {
    let state = applyHelperLine(emptyDelivery(NOW), lifecycle("a", "approved"), NOW);
    state = applyHelperLine(state, lifecycle("a", "ended", { label: null }), NOW + 1);
    const [[, ended]] = visibleStatuses(state, NOW + 2);
    expect(statusLine("a", ended, null, at)).toBe("Omnesis: Watch a · removed");
    state = applyHelperLine(state, lifecycle("b", "refused", { label: "" }), NOW + 3);
    expect(state.pending.at(-1)).toMatchObject({ watchId: "b", label: "" });
  });

  it("shows an ended watch for a while, then forgets it", () => {
    let state = applyHelperLine(
      emptyDelivery(NOW),
      lifecycle("a", "denied", { reason: "The owner declined this watch." }),
      NOW,
    );
    state = applyHelperLine(state, lifecycle("b", "approved"), NOW);
    expect(visibleStatuses(state, NOW + 1).map(([id]) => id)).toContain("a");
    expect(visibleStatuses(state, NOW + TERMINAL_STATUS_MS).map(([id]) => id)).toEqual(["b"]);
    state = applyHelperLine(state, lifecycle("b", "paused"), NOW + TERMINAL_STATUS_MS + 1);
    expect(Object.keys(state.statuses)).toEqual(["b"]);
  });

  it("drops a legacy ended status that has no time of its own", () => {
    const state = parseSessionDelivery(
      { statuses: { old: { state: "refused", label: "Old" } }, pending: [], announced: [] },
      NOW,
    );
    expect(visibleStatuses(state, NOW)).toEqual([]);
  });

  it("says a paused watch approved again was resumed, and counts its firings", () => {
    let state = applyHelperLine(emptyDelivery(NOW), lifecycle("a", "approved"), NOW);
    state = applyHelperLine(state, fired("a", "firing-1"), NOW + 1);
    state = applyHelperLine(state, fired("a", "firing-2"), NOW + 2);
    state = applyHelperLine(state, fired("a", "firing-2"), NOW + 3);
    state = applyHelperLine(
      state,
      lifecycle("a", "paused", { reason: "Paused at the agent's request." }),
      NOW + 4,
    );
    const [[, paused]] = visibleStatuses(state, NOW + 5);
    expect(statusLine("a", paused, null, at)).toBe(
      "Omnesis: Watch a · paused · fired 2 times, last at 10:42 — Paused at the agent's request.",
    );
    state = applyHelperLine(state, lifecycle("a", "approved"), NOW + 6);
    const [[, resumed]] = visibleStatuses(state, NOW + 7);
    expect(stateText(resumed)).toBe("resumed");
    expect(resumed.firings).toBe(2);
    const reread = parseSessionDelivery(JSON.parse(JSON.stringify(state)), NOW + 8);
    expect(reread.statuses.a).toEqual(resumed);
  });

  it("says plainly that a change of instructions awaits the owner, whatever the gateway's wording", () => {
    for (const reason of [
      "A change of its instructions waits for the owner's approval.",
      "Change awaiting your approval.",
    ]) {
      const line = lifecycle("a", "approved", { instructions: "pending", reason });
      expect(line.instructions).toBe("pending");
      const state = applyHelperLine(emptyDelivery(NOW), line, NOW);
      expect(state.statuses.a.instructions).toBe("pending");
      expect(statusLine("a", state.statuses.a, null, at)).toBe(
        "Omnesis: Watch a · active · change awaiting your approval",
      );
      expect(statusSummary(state.statuses.a)).toBe("active · change awaiting your approval");
    }
    // Another reason the gateway gave stays.
    const held = applyHelperLine(
      emptyDelivery(NOW),
      lifecycle("b", "paused", {
        instructions: "pending",
        reason: "The owner paused it. Change awaiting your approval.",
      }),
      NOW,
    );
    expect(statusLine("b", held.statuses.b, null, at)).toBe(
      "Omnesis: Watch b · paused · change awaiting your approval — The owner paused it.",
    );
    const approved = applyHelperLine(emptyDelivery(NOW), lifecycle("c", "approved"), NOW);
    expect(statusLine("c", approved.statuses.c, null, at)).toBe("Omnesis: Watch c · active");
  });

  it("links a pending change to the watch's instruction review", () => {
    const status = { label: "Bulletin", state: "approved", instructions: "pending" };
    expect(statusLine("watch 1", status, "https://gateway.example.com", at)).toContain(
      "Review https://gateway.example.com/portal/watches/watch%201/instructions",
    );
  });

  it("links an approval waiting for the owner to its page", () => {
    const state = applyHelperLine(
      emptyDelivery(NOW),
      lifecycle("a", "awaiting_approval", { approvalId: "approval 1" }),
      NOW,
    );
    expect(statusLine("a", state.statuses.a, "https://gateway.example.com", at)).toBe(
      "Omnesis: Watch a · awaiting approval — Open https://gateway.example.com/portal/watches/approvals/approval%201",
    );
  });
});

describe("decisions on held answers", () => {
  const decided = {
    type: "answer",
    watchId: "watch-1",
    eventId: "evt_decided",
    taskId: "task-1",
    decision: "approved",
    cursor: "c1_3_0",
  };

  it("reads the helper's answer line", () => {
    expect(parseHelperLine(JSON.stringify(decided))).toEqual(decided);
    expect(parseHelperLine(JSON.stringify({ ...decided, decision: "maybe" }))).toBeNull();
  });

  it("queues the decision once and tells the session to read the outcome", () => {
    let state = applyHelperLine(streaming(), firing("firing-1"), NOW);
    state = markAnnounced(state, ["firing-1"], NOW);
    state = applyHelperLine(state, decided, NOW);
    state = applyHelperLine(state, decided, NOW);
    expect(state.streams["watch-1"].cursor).toBe("c1_3_0");
    expect(state.pending).toEqual([
      {
        firingId: "evt_decided",
        watchId: "watch-1",
        label: "new mail",
        answerTaskId: "task-1",
        decision: "approved",
      },
    ]);
    expect(parseSessionDelivery(JSON.parse(JSON.stringify(state)), NOW)).toEqual(state);
    expect(promptFor(state.pending)).toBe(
      "The owner approved the held Omnesis answer about watch new mail; call get_answer_status taskId=task-1 to read the outcome.",
    );
    state = markAnnounced(state, ["evt_decided"], NOW);
    expect(applyHelperLine(state, decided, NOW).pending).toEqual([]);
  });

  it("keeps the decision wake through pending checks returned as Claude Code JSON", () => {
    const input = { taskId: "task-1" };
    for (const status of ["pending", "approval_required", "unknown"]) {
      const result = JSON.stringify({ ...input, status });
      for (const value of [result, { ...input, status }, [{ type: "text", text: result }]]) {
        expect(collectedAnswerTask(ANSWER_STATUS_TOOL, input, value, false)).toBeNull();
      }
    }
    for (const status of ["released", "released_with_reductions", "denied"]) {
      const result = JSON.stringify({ ...input, status });
      expect(collectedAnswerTask(ANSWER_STATUS_TOOL, input, result, false)).toBe("task-1");
      expect(
        collectedAnswerTask(ANSWER_STATUS_TOOL, { taskId: "other" }, result, false),
      ).toBeNull();
    }
    expect(collectedAnswerTask(ANSWER_STATUS_TOOL, input, [], false)).toBeNull();
  });

  it("drops the decision once the session collected the answer itself, before or after it arrives", () => {
    const tool = ANSWER_STATUS_TOOL;
    const released = {
      content: [{ type: "text", text: "The fictional invoice arrived on Monday." }],
      structuredContent: { status: "released", taskId: "task-1" },
    };
    const waiting = [
      { type: "text", text: "Omnesis requires user approval before it can release an answer." },
    ];
    expect(collectedAnswerTask(tool, { taskId: "task-1" }, released, false)).toBe("task-1");
    expect(
      collectedAnswerTask(
        tool,
        { taskId: "task-1" },
        [{ type: "text", text: "An answer." }],
        false,
      ),
    ).toBe("task-1");
    expect(collectedAnswerTask(tool, { taskId: "task-1" }, waiting, false)).toBeNull();
    for (const status of ["pending", "approval_required", "unknown"]) {
      expect(
        collectedAnswerTask(
          tool,
          { taskId: "task-1" },
          { structuredContent: { status, taskId: "task-1" } },
          false,
        ),
      ).toBeNull();
    }
    expect(
      collectedAnswerTask(
        tool,
        { taskId: "task-1" },
        [
          {
            type: "text",
            text: "Omnesis is still preparing this answer. No private answer content was returned.",
          },
        ],
        false,
      ),
    ).toBeNull();
    expect(collectedAnswerTask(tool, { taskId: "task-1" }, released, true)).toBeNull();
    expect(
      collectedAnswerTask("mcp__other__get_answer_status", { taskId: "task-1" }, released, false),
    ).toBeNull();

    // Queued before the session collected it: dropped.
    let state = applyHelperLine(streaming(), decided, NOW);
    expect(state.pending).toHaveLength(1);
    state = markAnswerCollected(state, "task-1", NOW);
    expect(state.pending).toEqual([]);
    // Arriving after: never queued.
    let later = markAnswerCollected(streaming(), "task-1", NOW);
    later = applyHelperLine(later, decided, NOW);
    expect(later.pending).toEqual([]);
    // Another answer's decision still comes through.
    later = applyHelperLine(later, { ...decided, eventId: "evt_other", taskId: "task-2" }, NOW);
    expect(later.pending.map((entry) => entry.answerTaskId)).toEqual(["task-2"]);
    expect(parseSessionDelivery(JSON.parse(JSON.stringify(later)), NOW)).toEqual(later);
  });
});
