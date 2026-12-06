// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  ANNOUNCED_LIMIT,
  SESSION_RETENTION_MS,
  applyHelperLine,
  emptyDelivery,
  helperConfig,
  isTicketTool,
  markAnnounced,
  mcpUrlFrom,
  parseHelperLine,
  parseSessionDelivery,
  promptFor,
  splitLines,
  staleSessionKeys,
  ticketFromResult,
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
