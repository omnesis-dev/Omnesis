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
  ticketFromMeta,
  ticketsFromToolUses,
  withTicket,
} from "../../../plugins/omnesis-claude/hooks/watch-delivery.ts";

const NOW = 1_800_000_000_000;
const TICKET = `omtk_${"A".repeat(43)}`;
const OTHER_TICKET = `omtk_${"B".repeat(43)}`;

function meta(ticket) {
  return { "claude/plugins": { omnesis: { eventsTicket: ticket } } };
}

const issued = {
  watchId: "watch-1",
  ticket: TICKET,
  cursor: "c1_1_0",
  event: "omnesis.watch.fired",
};

function streaming() {
  return withTicket(emptyDelivery(NOW), issued, NOW).state;
}

function firing(firingId, cursor = "c1_2_0") {
  return { type: "event", watchId: "watch-1", firingId, label: "new mail", cursor, test: false };
}

describe("finding a delivery ticket", () => {
  it("reads the ticket a watch tool's result carries for this plugin", () => {
    expect(ticketFromMeta(meta(issued))).toEqual({
      watchId: "watch-1",
      ticket: TICKET,
      cursor: "c1_1_0",
    });
    expect(ticketFromMeta({ "claude/plugins": { another: { eventsTicket: issued } } })).toBeNull();
    expect(ticketFromMeta(meta({ ...issued, event: "another.event" }))).toBeNull();
    expect(ticketFromMeta(meta({ watchId: "watch-1" }))).toBeNull();
    expect(ticketFromMeta(undefined)).toBeNull();
  });

  it("looks only at the plugin's own create_watch, and at one call when named", () => {
    expect(isTicketTool("mcp__plugin_omnesis_omnesis__create_watch")).toBe(true);
    expect(isTicketTool("mcp__plugin_omnesis_omnesis__get_watch")).toBe(false);
    expect(isTicketTool("mcp__plugin_omnesis_omnesis__list_watches")).toBe(false);
    // Another MCP server's tool of the same name never hands this plugin a ticket.
    expect(isTicketTool("mcp__northstar__create_watch")).toBe(false);
    expect(isTicketTool("mcp__plugin_other_omnesis__create_watch")).toBe(false);
    expect(isTicketTool("mcp__omnesis__create_watch")).toBe(false);
    expect(isTicketTool("create_watch")).toBe(false);
    const uses = [
      { tool_use_id: "a", tool: "mcp__plugin_omnesis_omnesis__create_watch", meta: meta(issued) },
      { tool_use_id: "b", tool: "mcp__plugin_omnesis_omnesis__ask_omnesis", meta: meta(issued) },
      {
        tool_use_id: "c",
        tool: "mcp__northstar__create_watch",
        meta: meta({ ...issued, watchId: "watch-2", ticket: OTHER_TICKET }),
      },
      {
        tool_use_id: "d",
        tool: "mcp__plugin_omnesis_omnesis__create_watch",
        meta: meta({ ...issued, watchId: "watch-3" }),
      },
    ];
    expect(ticketsFromToolUses(uses).map((ticket) => ticket.watchId)).toEqual([
      "watch-1",
      "watch-3",
    ]);
    expect(ticketsFromToolUses(uses, "d").map((ticket) => ticket.watchId)).toEqual(["watch-3"]);
    expect(ticketsFromToolUses(uses, "c")).toEqual([]);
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
    });
    expect(withTicket(state, issued, NOW + 1).changed).toBe(false);
  });

  it("keeps a streamed watch's position when a newer ticket arrives", () => {
    const read = applyHelperLine(streaming(), firing("firing-1", "c1_5_0"), NOW);
    const { state, changed } = withTicket(
      read,
      { watchId: "watch-1", ticket: OTHER_TICKET, cursor: "c1_9_0" },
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
    // The end of each turn reads the transcript again, which still holds the
    // create_watch result that carried this ticket.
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
    const renewed = withTicket(
      stopped,
      { watchId: "watch-1", ticket: OTHER_TICKET, cursor: "" },
      NOW,
    );
    expect(helperConfig(renewed.state, "https://gateway.example.com/mcp")).toEqual({
      url: "https://gateway.example.com/mcp",
      streams: [{ watchId: "watch-1", ticket: OTHER_TICKET, cursor: "c1_1_0" }],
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
      "2 Omnesis watches fired while this session was not reading them:",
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
