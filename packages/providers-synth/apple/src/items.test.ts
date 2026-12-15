// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The items the synthetic chat, call-log and voicemail documents declare,
 * over every universe that has these sources: each declaration is sound, ids
 * are unique in a source, a parent names an item that exists, and the bodies
 * are the ones the fixtures have always rendered.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test, vi } from "vitest";
import { getUniversesDir } from "@omnesis/providers-synth-common";
import { ProviderId, SourceId, documentItemsProblem } from "@omnesis/types";
import type { DocumentInput, DocumentItem } from "@omnesis/types";

type Fixtures = typeof import("./fixtures.js");
type Chat = ReturnType<Fixtures["loadChats"]>[number];
type CallDay = ReturnType<Fixtures["loadCallLog"]>[number];
type VoicemailDay = ReturnType<Fixtures["loadVoicemails"]>[number];
type Cast = Pick<typeof import("@omnesis/providers-synth-common"), "getPerson" | "resolvePerson">;

const ACCOUNT = "john.smith@icloud.example";
const ctx = (type: string) => ({
  sourceId: SourceId(`${type}:${ACCOUNT}`),
  providerId: ProviderId(`apple:${ACCOUNT}`),
});

const SAVED_UNIVERSE = process.env.OMNESIS_SYNTH_UNIVERSE;
afterAll(() => {
  if (SAVED_UNIVERSE === undefined) delete process.env.OMNESIS_SYNTH_UNIVERSE;
  else process.env.OMNESIS_SYNTH_UNIVERSE = SAVED_UNIVERSE;
});

/** The fixture module and the cast, loaded afresh for one universe. */
async function inUniverse(universe: string): Promise<{ fixtures: Fixtures; cast: Cast }> {
  process.env.OMNESIS_SYNTH_UNIVERSE = universe;
  vi.resetModules();
  const fixtures = await import("./fixtures.js");
  const cast = await import("@omnesis/providers-synth-common");
  return { fixtures, cast };
}

function universesWith(source: string): string[] {
  const dir = getUniversesDir();
  return readdirSync(dir)
    .filter((name) => existsSync(join(dir, name, "sources", source)))
    .sort();
}

function itemsOf(doc: DocumentInput): DocumentItem[] {
  expect(doc.items, doc.externalId).toBeDefined();
  expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
  return doc.items!.items;
}
const shown = (doc: DocumentInput, item: DocumentItem) => doc.content.slice(item.start, item.end);
const words = (doc: DocumentInput, item: DocumentItem) =>
  item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);
const stable = ({
  start: _start,
  end: _end,
  textStart: _textStart,
  textEnd: _textEnd,
  ...facts
}: DocumentItem) => facts;

function duration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
}

/** A chat day's body as lines joined, for a day that uses none of the optional message fields. */
function chatBodyAsLines(e: Chat, cast: Cast): string {
  const lines = e.messages.map((m) => {
    const speaker =
      m.from === "self" ? "You" : e.participants ? cast.getPerson(m.from).name : e.chatTitle;
    return `[${m.at.slice(11, 16)}] ${speaker}: ${m.text}`;
  });
  return `# ${e.chatTitle} — ${e.date}\n\n${lines.join("\n")}`;
}

/** A call-log day's body as lines joined, the total spliced in above the calls. */
function callBodyAsLines(e: CallDay, cast: Cast): string {
  const lines = [`# Calls — ${e.date}`, ""];
  let total = 0;
  for (const call of e.calls) {
    const outgoing = call.direction === "outgoing";
    const label = call.counterparty ? cast.getPerson(call.counterparty).name : "Unknown";
    let qualifier: string;
    if (call.connected) {
      qualifier = `, ${duration(call.durationSeconds)}`;
      total += call.durationSeconds;
    } else {
      qualifier = outgoing ? " (no answer)" : ", missed";
    }
    lines.push(
      `- ${call.time.slice(11, 16)} ${outgoing ? "Outgoing" : "Incoming"} ${
        call.medium === "facetime" ? "FaceTime" : "Phone"
      } ${outgoing ? "→" : "←"} ${label}${qualifier}`,
    );
  }
  lines.splice(
    2,
    0,
    `**Total:** ${e.calls.length} call${e.calls.length === 1 ? "" : "s"}, ${duration(total)}`,
    "",
  );
  return lines.join("\n");
}

/** A voicemail day's body as lines joined and trimmed at its end. */
function voicemailBodyAsLines(e: VoicemailDay, cast: Cast): string {
  const lines = [`# Voicemail — ${e.date}`, ""];
  for (const voicemail of e.voicemails) {
    const phone = voicemail.caller
      ? (cast.resolvePerson(voicemail.caller).phones[0] ?? null)
      : null;
    lines.push(
      `## ${voicemail.time.slice(11, 16)} — ${phone ?? "Unknown caller"} (${duration(voicemail.durationSeconds)})`,
      "",
      voicemail.transcript,
      "",
    );
  }
  return lines.join("\n").trimEnd();
}

const usesOptionalFields = (e: Chat) =>
  e.messages.some((m) => m.tapbacks || m.audio || m.retracted || m.system);

describe.each(universesWith("apple-imessage"))("chat days of universe %s", (universe) => {
  test("every day declares sound items, unique ids, real parents and the body it always had", async () => {
    const { fixtures, cast } = await inUniverse(universe);
    const chats = fixtures.loadChats();
    const days = chats.map((entry) => ({
      entry,
      doc: fixtures.mapChat(entry, ctx("apple-imessage"))[0]!,
    }));
    const byExternalId = new Map(days.map(({ doc }) => [doc.externalId, doc]));
    const ids = new Set<string>();
    let count = 0;
    for (const { entry, doc } of days) {
      const items = itemsOf(doc);
      expect(items).toHaveLength(entry.messages.length);
      items.forEach((item, index) => {
        const message = entry.messages[index]!;
        count += 1;
        ids.add(item.id);
        expect(item.at).toBe(message.at);
        const expected = message.system
          ? undefined
          : message.retracted
            ? message.audio?.transcript
            : message.text || message.audio?.transcript;
        expect(words(doc, item)).toBe(expected || undefined);
        if (item.parent) {
          const holder = item.parent.externalId ? byExternalId.get(item.parent.externalId) : doc;
          expect(holder, `${doc.externalId} → ${item.parent.externalId}`).toBeDefined();
          expect(holder!.items!.items.some((other) => other.id === item.parent!.id)).toBe(true);
        }
      });
      if (!usesOptionalFields(entry)) {
        expect(doc.content.startsWith(chatBodyAsLines(entry, cast))).toBe(true);
        const rest = doc.content.slice(chatBodyAsLines(entry, cast).length);
        expect(rest === "" || rest.startsWith("\n---\n**Attachments:** ")).toBe(true);
      }
    }
    expect(ids.size).toBe(count);
  });
});

describe.each(universesWith("apple-call-log"))("call-log days of universe %s", (universe) => {
  test("every day declares its calls under the ids of their analytics rows, body unchanged", async () => {
    const { fixtures, cast } = await inUniverse(universe);
    const days = fixtures.loadCallLog();
    const rowIds = fixtures.mapCallLogRecords(days).map((row) => String(row.id));
    const ids: string[] = [];
    let undeclared = 0;
    for (const entry of days) {
      const doc = fixtures.mapCallLog(entry, ctx("apple-call-log"));
      expect(doc.content).toBe(callBodyAsLines(entry, cast));
      const items = itemsOf(doc);
      undeclared += entry.calls.length - items.length;
      const lines = doc.content.split("\n").slice(4);
      for (const item of items) {
        ids.push(item.id);
        expect(lines).toContain(shown(doc, item));
        expect(item.textStart).toBeUndefined();
      }
    }
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(rowIds).toContain(id);
    // Only a call a fixture leaves indistinguishable from another goes undeclared.
    expect(undeclared).toBe(rowIds.length - new Set(rowIds).size);
  });
});

describe.each(universesWith("apple-voicemail"))("voicemail days of universe %s", (universe) => {
  test("every day declares its voicemails with their transcripts for words, body unchanged", async () => {
    const { fixtures, cast } = await inUniverse(universe);
    const ids: string[] = [];
    for (const entry of fixtures.loadVoicemails()) {
      const doc = fixtures.mapVoicemail(entry, ctx("apple-voicemail"));
      expect(doc.content).toBe(voicemailBodyAsLines(entry, cast));
      const items = itemsOf(doc);
      expect(items).toHaveLength(entry.voicemails.length);
      items.forEach((item, index) => {
        const voicemail = entry.voicemails[index]!;
        ids.push(item.id);
        expect(item.id).toBe(voicemail.id);
        expect(item.at).toBe(voicemail.time);
        expect(words(doc, item)).toBe(voicemail.transcript.trimEnd() || undefined);
        expect(item.flags).toBeUndefined();
      });
    }
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe.each(["e2e-minimal", "default", "replicated"])(
  "the trail-crew and one-to-one conversations of universe %s",
  (universe) => {
    async function days() {
      const { fixtures, cast } = await inUniverse(universe);
      const [dave, carol, emma] = ["p_dave", "p_carol", "p_emma"].map(
        (ref) => cast.getPerson(ref).name,
      ) as [string, string, string];
      const docs = new Map<string, DocumentInput>();
      for (const entry of fixtures.loadChats()) {
        docs.set(entry.externalId, fixtures.mapChat(entry, ctx("apple-imessage"))[0]!);
      }
      const item = (externalId: string, id: string) => {
        const doc = docs.get(externalId)!;
        const found = itemsOf(doc).find((candidate) => candidate.id === id);
        expect(found, `${externalId} ${id}`).toBeDefined();
        return { doc, item: found! };
      };
      return { docs, item, dave, carol, emma };
    }

    test("a group day: repeated senders, a reaction line outside the words, a system line", async () => {
      const { docs, item, dave, carol, emma } = await days();
      const doc = docs.get("synth-apple-im-101")!;
      expect(doc.content).toBe(
        [
          "# Trail crew — 2025-09-16",
          "",
          `[07:02] ${dave}: Ridge loop on Saturday? Forecast says clear until two.`,
          `[07:04] ${carol}: I'm in 🥾 — 山頂でお昼にしよう`,
          `[07:05] ${dave}: Bring the big thermos then.`,
          "[07:09] You: I can drive. Leaving the north car park at 6:30.",
          `  → ${carol} 👍, ${emma} ❤️`,
          `[07:10] ${dave}: Perfect.`,
          `[07:12] _${dave} named the conversation Trail crew_`,
        ].join("\n"),
      );
      const items = itemsOf(doc);
      expect(items.map((each) => each.id)).toEqual(
        ["01", "02", "03", "04", "05", "06"].map((n) => `im_trail_crew:TC-0916-${n}`),
      );
      expect(items.filter((each) => each.author?.name === dave)).toHaveLength(3);
      const own = item("synth-apple-im-101", "im_trail_crew:TC-0916-04");
      expect(words(doc, own.item)).toBe("I can drive. Leaving the north car park at 6:30.");
      expect(shown(doc, own.item).endsWith(`\n  → ${carol} 👍, ${emma} ❤️`)).toBe(true);
      expect(own.item.flags).toEqual(["fromSelf"]);
      expect(own.item.author).toMatchObject({ name: "You", isSelf: true });
      expect(words(doc, items[1]!)).toBe("I'm in 🥾 — 山頂でお昼にしよう");
      expect(items[1]!.author).toEqual({
        name: carol,
        identifiers: [
          { kind: "email", value: "carol.nakamura@globex.example" },
          { kind: "phone", value: "+15550105" },
        ],
      });
      const system = items[5]!;
      expect(system.flags).toEqual(["system"]);
      expect(system.author).toBeUndefined();
      expect(system.textStart).toBeUndefined();
    });

    test("the next day: a reply to the owner across days, an edit, an unsent message, right-to-left text, a voice clip", async () => {
      const { docs, item, carol, emma } = await days();
      const doc = docs.get("synth-apple-im-103")!;
      expect(doc.content).toBe(
        [
          "# Trail crew — 2025-09-17",
          "",
          `[18:20] ${emma}: Is there room for one more in the car?`,
          "[18:22] You: Yes, one seat left.",
          `[18:30] ${carol}: `,
          `[18:31] ${carol}: שכחתי את המפה בבית, מישהו יכול להדפיס?`,
          `[18:33] ${emma}: [Audio, 0:14]: I will print two copies of the route tonight.`,
        ].join("\n"),
      );
      const reply = item("synth-apple-im-103", "im_trail_crew:TC-0917-01").item;
      expect(reply.parent).toEqual({
        id: "im_trail_crew:TC-0916-04",
        externalId: "synth-apple-im-101",
      });
      expect(reply.flags).toEqual(["repliesToSelf"]);
      const edited = item("synth-apple-im-103", "im_trail_crew:TC-0917-02").item;
      expect(edited.parent).toEqual({ id: "im_trail_crew:TC-0917-01" });
      expect(edited.flags).toEqual(["fromSelf", "edited"]);
      const unsent = item("synth-apple-im-103", "im_trail_crew:TC-0917-03");
      expect(unsent.item.textStart).toBeUndefined();
      expect(shown(doc, unsent.item)).toBe(`[18:30] ${carol}: `);
      const rtl = item("synth-apple-im-103", "im_trail_crew:TC-0917-04");
      expect(words(doc, rtl.item)).toBe("שכחתי את המפה בבית, מישהו יכול להדפיס?");
      const clip = item("synth-apple-im-103", "im_trail_crew:TC-0917-05");
      expect(words(doc, clip.item)).toBe("I will print two copies of the route tonight.");
    });

    test("the third day: a reply within the day and a reaction to it", async () => {
      const { docs, item, dave } = await days();
      const doc = docs.get("synth-apple-im-105")!;
      const own = item("synth-apple-im-105", "im_trail_crew:TC-0918-03");
      expect(own.item.parent).toEqual({ id: "im_trail_crew:TC-0918-01" });
      expect(own.item.flags).toEqual(["fromSelf"]);
      expect(shown(doc, own.item)).toBe(`[05:57] You: No rush.\n  → ${dave} 😂`);
      expect(words(doc, own.item)).toBe("No rush.");
    });

    test("the one-to-one chat over the same three days", async () => {
      const { docs, item, carol } = await days();
      const reply = item("synth-apple-im-104", "im_carol:CN-0917-01").item;
      expect(reply.parent).toEqual({ id: "im_carol:CN-0916-03", externalId: "synth-apple-im-102" });
      expect(reply.flags).toEqual(["repliesToSelf"]);
      expect(item("synth-apple-im-104", "im_carol:CN-0917-02").item.flags).toEqual([
        "fromSelf",
        "edited",
      ]);
      expect(item("synth-apple-im-104", "im_carol:CN-0917-03").item.textStart).toBeUndefined();
      const third = docs.get("synth-apple-im-106")!;
      expect(third.content).toBe(
        [
          `# ${carol} — 2025-09-18`,
          "",
          `[13:05] ${carol}: [Audio, 0:06]: I am at the corner table by the window.`,
          "[13:06] You: 今行きます — two minutes",
          `  → ${carol} 👍`,
          `[13:20] ${carol}: وصلت الطلبات 🙂`,
        ].join("\n"),
      );
      const [clip, cjk, arabic] = itemsOf(third);
      expect(words(third, clip!)).toBe("I am at the corner table by the window.");
      expect(words(third, cjk!)).toBe("今行きます — two minutes");
      expect(words(third, arabic!)).toBe("وصلت الطلبات 🙂");
      expect(itemsOf(docs.get("synth-apple-im-102")!).map((each) => each.author?.name)).toEqual([
        carol,
        carol,
        "You",
      ]);
    });
  },
);

describe("a chat day as its fixture changes", () => {
  async function minimal() {
    const { fixtures, cast } = await inUniverse("e2e-minimal");
    const base = fixtures.loadChats().find((entry) => entry.externalId === "synth-apple-im-101")!;
    const render = (entry: Chat) => fixtures.mapChat(entry, ctx("apple-imessage"))[0]!;
    const dave = cast.getPerson("p_dave").name;
    const emma = cast.getPerson("p_emma").name;
    return { base, render, dave, emma };
  }
  const edit = (entry: Chat, index: number, change: Partial<Chat["messages"][number]>): Chat => ({
    ...entry,
    messages: entry.messages.map((m, at) => (at === index ? { ...m, ...change } : m)),
  });

  test("a reaction arriving changes the body and no item's id, time or fingerprint", async () => {
    const { base, render, emma } = await minimal();
    const before = render(base);
    const after = render(edit(base, 0, { tapbacks: [{ from: "p_emma", reaction: "🎉" }] }));
    expect(after.content).not.toBe(before.content);
    expect(itemsOf(after).map(stable)).toEqual(itemsOf(before).map(stable));
    expect(itemsOf(after)[1]!.start - itemsOf(before)[1]!.start).toBe(`\n  → ${emma} 🎉`.length);
    expect(words(after, itemsOf(after)[0]!)).toBe(words(before, itemsOf(before)[0]!));
  });

  test("an edit changes one fingerprint and sets one flag", async () => {
    const { base, render } = await minimal();
    const before = itemsOf(render(base));
    const after = itemsOf(
      render(edit(base, 2, { text: "Bring both thermoses.", editedAt: "2025-09-16T07:06:00Z" })),
    );
    expect(after[2]!.id).toBe(before[2]!.id);
    expect(after[2]!.fingerprint).not.toBe(before[2]!.fingerprint);
    expect(after[2]!.flags).toEqual(["edited"]);
    for (const index of [0, 1, 3, 4, 5]) {
      expect(stable(after[index]!)).toEqual(stable(before[index]!));
    }
  });

  test("an unsent message keeps its id and loses its words", async () => {
    const { base, render, dave } = await minimal();
    const before = itemsOf(render(base));
    const doc = render(edit(base, 4, { retracted: true }));
    const after = itemsOf(doc);
    expect(after[4]!.id).toBe(before[4]!.id);
    expect(after[4]!.textStart).toBeUndefined();
    expect(shown(doc, after[4]!)).toBe(`[07:10] ${dave}: `);
    expect(after[4]!.fingerprint).not.toBe(before[4]!.fingerprint);
  });

  test("a message without a guid is named from its sender and time, whatever it says", async () => {
    const { base, render } = await minimal();
    const bare = {
      ...base,
      messages: base.messages.map(({ guid: _guid, ...m }) => m),
    };
    const first = itemsOf(render(bare));
    const reworded = itemsOf(render(edit(bare, 0, { text: "Something else entirely" })));
    expect(new Set(first.map((item) => item.id)).size).toBe(first.length);
    for (const item of first) expect(item.id).toMatch(/^im_trail_crew:synth-[0-9a-f]{24}$/);
    expect(reworded.map((item) => item.id)).toEqual(first.map((item) => item.id));
    expect(reworded[0]!.fingerprint).not.toBe(first[0]!.fingerprint);
  });

  test("two messages of one sender in one minute get two ids; a repeated guid is declared once", async () => {
    const { base, render } = await minimal();
    const twin = { from: "p_dave", at: "2025-09-16T07:30:00Z", text: "Same minute" };
    const doc = render({ ...base, messages: [twin, { ...twin, text: "Again" }] });
    const items = itemsOf(doc);
    expect(items).toHaveLength(2);
    expect(items[0]!.id).not.toBe(items[1]!.id);

    const repeated = render({
      ...base,
      messages: [
        { ...twin, guid: "DUP" },
        { ...twin, guid: "DUP", text: "Second copy" },
      ],
    });
    expect(itemsOf(repeated).map((item) => item.id)).toEqual(["im_trail_crew:DUP"]);
    expect(repeated.content).toContain("Second copy");
  });

  test("a reply to a message no fixture holds, or to itself, has no parent", async () => {
    const { base, render } = await minimal();
    const unknown = itemsOf(render(edit(base, 1, { replyTo: "NOWHERE" })));
    expect(unknown[1]!.parent).toBeUndefined();
    const own = itemsOf(render(edit(base, 1, { replyTo: "TC-0916-02" })));
    expect(own[1]!.parent).toBeUndefined();
  });

  test("a voice clip beside written text leaves the text as the words", async () => {
    const { base, render, dave } = await minimal();
    const doc = render(edit(base, 0, { text: "Listen", audio: { transcript: "The spoken part" } }));
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(`[07:02] ${dave}: Listen\n[Audio]: The spoken part`);
    expect(words(doc, item!)).toBe("Listen");
  });

  test("attachment markers follow the last item and belong to none", async () => {
    const { base, render } = await minimal();
    const doc = render(
      edit(base, 4, {
        attachments: [{ filename: "route.pdf", mimeType: "application/pdf", sizeBytes: 2048 }],
      }),
    );
    const items = itemsOf(doc);
    expect(doc.content.slice(items.at(-1)!.end)).toMatch(/^\n---\n\*\*Attachments:\*\* route\.pdf/);
  });
});

describe("a call-log day as its fixture changes", () => {
  async function minimal() {
    const { fixtures, cast } = await inUniverse("e2e-minimal");
    const base = fixtures.loadCallLog()[0]!;
    const render = (entry: CallDay) => fixtures.mapCallLog(entry, ctx("apple-call-log"));
    const daniel = cast.getPerson(base.calls[1]!.counterparty!).name;
    return { base, render, fixtures, daniel };
  }

  test("authors, flags and the total line outside every item", async () => {
    const { base, render, fixtures, daniel } = await minimal();
    const doc = render(base);
    const [outgoing, incoming] = itemsOf(doc);
    expect(doc.content.slice(0, outgoing!.start)).toBe(
      "# Calls — 2025-09-05\n\n**Total:** 2 calls, 12m\n\n",
    );
    expect(outgoing!.author).toEqual({
      isSelf: true,
      identifiers: [{ kind: "email", value: ACCOUNT }],
    });
    expect(outgoing!.flags).toEqual(["fromSelf"]);
    expect(incoming!.flags).toBeUndefined();
    expect(incoming!.author?.name).toBe(daniel);
    const peers = new Set(
      (doc.metadata.people ?? []).flatMap((p) => [...(p.emails ?? []), ...(p.phones ?? [])]),
    );
    for (const identifier of incoming!.author?.identifiers ?? []) {
      expect(peers.has(identifier.value)).toBe(true);
    }
    const local = itemsOf(
      fixtures.mapCallLog(base, {
        sourceId: SourceId("apple-call-log:local"),
        providerId: ProviderId("apple:local"),
      }),
    );
    expect(local[0]!.author).toEqual({ isSelf: true });
  });

  test("a call added rewrites the total and moves the others unchanged; a longer call changes its fingerprint", async () => {
    const { base, render } = await minimal();
    const before = itemsOf(render(base));
    const added = {
      id: "call-added",
      time: "2025-09-05T06:00:00Z",
      direction: "incoming" as const,
      medium: "phone" as const,
      durationSeconds: 3600,
      connected: true,
      counterparty: null,
    };
    const doc = render({ ...base, calls: [added, ...base.calls] });
    expect(doc.content).toContain("**Total:** 3 calls, 72m\n");
    const after = itemsOf(doc);
    expect(after[0]!.author).toBeUndefined();
    expect(after.slice(1).map(({ start: _s, end: _e, ...facts }) => facts)).toEqual(
      before.map(({ start: _s, end: _e, ...facts }) => facts),
    );
    expect(after[1]!.start).toBeGreaterThan(before[0]!.start);

    const longer = itemsOf(
      render({
        ...base,
        calls: base.calls.map((call, index) =>
          index === 0 ? { ...call, id: before[0]!.id, durationSeconds: 721 } : call,
        ),
      }),
    );
    expect(longer[0]!.id).toBe(before[0]!.id);
    expect(longer[0]!.fingerprint).not.toBe(before[0]!.fingerprint);
  });

  test("two calls a fixture leaves indistinguishable: the second is written and not declared", async () => {
    const { base, render } = await minimal();
    const doc = render({ ...base, calls: [base.calls[0]!, base.calls[0]!] });
    expect(itemsOf(doc)).toHaveLength(1);
    expect(doc.content.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(2);
  });
});

describe("a voicemail day as its fixture changes", () => {
  async function minimal() {
    const { fixtures, cast } = await inUniverse("e2e-minimal");
    const base = fixtures.loadVoicemails()[0]!;
    const render = (entry: VoicemailDay) => fixtures.mapVoicemail(entry, ctx("apple-voicemail"));
    return { base, render, cast };
  }

  test("the caller is the author, by the phone their participant entry carries", async () => {
    const { base, render, cast } = await minimal();
    const phone = cast.resolvePerson(base.voicemails[0]!.caller!).phones[0]!;
    const doc = render(base);
    const [first] = itemsOf(doc);
    expect(first!.author).toEqual({ identifiers: [{ kind: "phone", value: phone }] });
    expect(doc.metadata.people?.some((person) => person.phones?.includes(phone))).toBe(true);
    expect(shown(doc, first!).startsWith(`## 10:15 — ${phone} (24s)\n\n`)).toBe(true);
    const unknown = render({
      ...base,
      voicemails: [{ ...base.voicemails[0]!, caller: null }],
    });
    expect(itemsOf(unknown)[0]!.author).toBeUndefined();
  });

  test.each([
    ["no transcript in the middle", ["first", "", "last"]],
    ["no transcript at the end", ["first", "second", ""]],
    ["no transcript at all", ["", "", ""]],
    ["whitespace after the last word", ["first  ", "second\n", "last \n\n"]],
    ["other scripts", ["折り返しお電話ください。", "اتصل بي 🙂", "שלום 👨‍👩‍👧"]],
  ])("with %s the body is the joined lines and the words are the transcripts", async (_, texts) => {
    const { base, render, cast } = await minimal();
    const entry: VoicemailDay = {
      ...base,
      voicemails: texts.map((transcript, index) => ({
        ...base.voicemails[0]!,
        id: `vm-${index}`,
        time: `2025-09-06T1${index}:00:00Z`,
        transcript,
      })),
    };
    const doc = render(entry);
    expect(doc.content).toBe(voicemailBodyAsLines(entry, cast));
    const items = itemsOf(doc);
    expect(items.map((item) => item.id)).toEqual(["vm-0", "vm-1", "vm-2"]);
    items.forEach((item, index) => {
      const last = index === texts.length - 1;
      const expected = last ? texts[index]!.trimEnd() : texts[index]!;
      expect(words(doc, item)).toBe(expected || undefined);
    });
  });

  test("a transcript changing changes the fingerprint under the same id; a repeated id is declared once", async () => {
    const { base, render } = await minimal();
    const before = itemsOf(render(base));
    const after = itemsOf(
      render({
        ...base,
        voicemails: base.voicemails.map((voicemail, index) =>
          index === 0 ? { ...voicemail, transcript: "A different message." } : voicemail,
        ),
      }),
    );
    expect(after[0]!.id).toBe(before[0]!.id);
    expect(after[0]!.fingerprint).not.toBe(before[0]!.fingerprint);
    expect(after[1]!.fingerprint).toBe(before[1]!.fingerprint);

    const repeated = render({ ...base, voicemails: [base.voicemails[0]!, base.voicemails[0]!] });
    expect(itemsOf(repeated)).toHaveLength(1);
    expect(repeated.content.match(/^## /gm)).toHaveLength(2);
  });
});
