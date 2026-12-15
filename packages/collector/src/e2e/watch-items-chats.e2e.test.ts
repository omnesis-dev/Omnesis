// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Watches on the messages of a chat, on six chat platforms.
 *
 * Each platform's days are rendered the way its source renders them (item id
 * format, line format, the flags its profile declares) and pushed through
 * `POST /documents` into a gateway whose ontology holds the source's real
 * profile. A platform starts with days of history older than what the journal
 * calls news, has the watches people ask for installed over the whole journal,
 * and then receives an afternoon of new messages in the ticks a sync delivers
 * them in: a day re-sent with more messages, then with edits.
 *
 * Every watch has an oracle: the messages of the afternoon that a predicate
 * written against the chat itself selects. A watch is right when it fired on
 * exactly those, once each.
 *
 * No model runs. The one judged watch asks a scripted `watch-judge` that
 * decides from the judged message's own words and records what it was shown.
 */

import "./synth-env.js";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";
import {
  addWatch,
  awaitFiredItems,
  DAVID,
  DAY_MS,
  dayExternalId,
  documentId,
  firedItemIds,
  firingsOf,
  generateHistory,
  itemEvents,
  itemNode,
  itemWatch,
  JAMIE,
  ledgerCaughtUp,
  liveWindowStart,
  MAYA,
  MINUTE_MS,
  newChat,
  PLATFORMS,
  refusalCodes,
  renderChats,
  renderDay,
  say,
  seeded,
  awaitEvaluated,
  sourceIdOf,
  startScriptedJudge,
  until,
  utcDay,
  documentWatch,
  type Chat,
  type ChatMessage,
  type GatewayJson,
  type PlatformKey,
  type ScriptedJudge,
} from "./watch-items-helpers.js";
import type { DocumentInput, DocumentItemFlag } from "@omnesis/types";

const ALL_FLAGS: readonly DocumentItemFlag[] = [
  "fromSelf",
  "mentionsSelf",
  "repliesToSelf",
  "automated",
  "edited",
  "system",
];

/** What the scripted judge takes "says they will be late" to mean, of a message's own words. */
const SAYS_LATE = /\b(will be|am running|running) late\b/i;

interface DocumentView {
  id: string;
  content: string;
  itemNoun?: string;
  items?: {
    id: string;
    at: string;
    textStart?: number;
    textEnd?: number;
    flags: string[];
    author: { name?: string; personId: string | null; isSelf?: boolean } | null;
    parent?: { id: string; documentId?: string | null } | null;
  }[];
}

let harness: SyntheticE2EHarness;
let judge: ScriptedJudge;
let json: GatewayJson;
let watchDb: string;
let live: number;
/** The phone the gateway notifies, and what it has collected from the gateway so far. */
let phone: { authToken: string };
const claimed: string[] = [];

beforeAll(async () => {
  judge = await startScriptedJudge((text) => SAYS_LATE.test(text));
  harness = new SyntheticE2EHarness({
    gatewayMode: "experimental",
    labFeatures: { watches: true },
    universe: "e2e-minimal",
    apnsBackend: "fake",
    extraInference: {
      backends: { scripted: { type: "http", url: judge.url } },
      assignments: { "watch-judge": `scripted/${judge.modelId}` },
    },
    extraGatewayConfig: {
      gateway: {
        watch: {
          drainIntervalMs: 250,
          idleIntervalMs: 250,
          evaluateIntervalMs: 250,
          idleEvaluateIntervalMs: 250,
          judge: { dailyCap: 5_000, perWatchDailyCap: 5_000 },
          delivery: { dailyCap: 200, perWatchDailyCap: 50 },
        },
      },
    },
  });
  await harness.start();
  json = (path, init) => harness.gatewayJson(path, init);
  watchDb = join(harness.getConfigDir(), "watch.db");
  phone = await harness.registerFakeIosDevice();
  live = liveWindowStart();
}, 300_000);

afterAll(async () => {
  await harness?.destroy();
  await judge?.close();
}, 60_000);

async function push(documents: DocumentInput[]): Promise<void> {
  await harness.getGatewayClient().upsertDocuments(documents);
}

async function journaled(sourceId: string): Promise<void> {
  await until(
    `the journal to have read every document of ${sourceId}`,
    () => ledgerCaughtUp(harness.getDbPath(), watchDb, sourceId),
    (caughtUp) => caughtUp,
    180_000,
  );
}

const PLATFORM_KEYS: readonly PlatformKey[] = [
  "whatsapp",
  "imessage",
  "slack",
  "beeper",
  "telegram",
  "discord",
];

describe.each(PLATFORM_KEYS)("messages on %s", (key) => {
  const platform = PLATFORMS[key];
  const source = platform.sourceType;
  const sourceId = sourceIdOf(platform);
  const has = (flag: DocumentItemFlag): boolean => platform.flags.includes(flag);
  const at = (minutes: number): number => live + minutes * MINUTE_MS;
  const named = (name: string): { path: string; op: string; value: string } => ({
    path: platform.chatNameField,
    op: "eq",
    value: name,
  });
  const inGroup = (group: boolean): { path: string; op: string; value: boolean }[] =>
    platform.groupField ? [{ path: platform.groupField, op: "eq", value: group }] : [];

  let chats: Chat[];
  let mayaDm: Chat;
  let jamieDm: Chat;
  let studio: Chat;
  let crew: Chat;
  let welcome: ChatMessage;
  let mayaId: string;
  let jamieId: string;
  const watches = new Map<string, string>();
  const m: Record<string, ChatMessage> = {};

  /** Every message of the afternoon the platform's source would render, with its chat. */
  const afternoon = (): { chat: Chat; message: ChatMessage }[] =>
    chats.flatMap((chat) =>
      chat.messages
        .filter((message) => message.at >= live)
        .filter((message) => message.from !== "system" || has("system"))
        .map((message) => ({ chat, message })),
    );
  const ids = (pick: (message: ChatMessage, chat: Chat) => boolean): string[] =>
    afternoon()
      .filter(({ chat, message }) => pick(message, chat))
      .map(({ chat, message }) => platform.itemId(chat, message))
      .sort();
  const idOf = (chat: Chat, message: ChatMessage): string => platform.itemId(chat, message);
  const isBot = (message: ChatMessage): boolean =>
    typeof message.from === "object" && "bot" in message.from;
  const parentOf = (chat: Chat, message: ChatMessage): ChatMessage | undefined =>
    message.replyTo === undefined
      ? undefined
      : chat.messages.find((candidate) => candidate.n === message.replyTo);

  const watch = (name: string): string => {
    const id = watches.get(name);
    if (!id) throw new Error(`no watch named ${name} was installed on ${key}`);
    return id;
  };

  async function install(name: string, definition: Record<string, unknown>): Promise<void> {
    // From the start of the journal: anything the history announced would fire it.
    watches.set(name, await addWatch(json, { ...definition, name: `${key}-${name}` }, 0));
  }

  /** The watch fired on exactly these items, having evaluated everything the journal holds. */
  async function firedExactly(name: string, expected: readonly string[]): Promise<void> {
    await awaitFiredItems(json, watch(name), expected, `${key} ${name}`);
    await awaitEvaluated(json, watch(name));
    expect(await firedItemIds(json, watch(name)), `${key} ${name}`).toEqual([...expected].sort());
  }

  async function readDocument(chat: Chat, day: string): Promise<DocumentView> {
    const id = documentId(harness.getDbPath(), sourceId, dayExternalId(platform, chat, day));
    if (!id) throw new Error(`no stored document for ${chat.name} on ${day}`);
    return json<DocumentView>(`/documents/${id}`);
  }

  /** The stored person a cast member's messages resolved to, read from a day of their chat. */
  async function personOf(chat: Chat, name: string): Promise<string> {
    const day = utcDay(chat.messages[0]?.at ?? 0);
    const found = await until(
      `${name}'s messages on ${key} to name a stored person`,
      async () =>
        (await readDocument(chat, day)).items?.find((item) => item.author?.name === name)?.author
          ?.personId ?? null,
      (personId) => personId !== null,
      120_000,
    );
    return found as string;
  }

  async function pushDays(...changed: Chat[]): Promise<void> {
    const day = utcDay(live);
    await push(changed.flatMap((chat) => renderDay(platform, chat, day)));
  }

  beforeAll(async () => {
    // ── What the source held before anybody asked for a watch ──────────────
    const oldDay = Date.parse(`${utcDay(live - 10 * DAY_MS)}T00:00:00.000Z`);
    chats = generateHistory({
      seed: 100 + PLATFORM_KEYS.indexOf(key),
      directChats: 2,
      groupChats: 2,
      days: 2,
      messagesPerDay: 6,
      newestDayStart: oldDay,
    });
    mayaDm = chats.find((chat) => !chat.group && chat.members[0] === MAYA) as Chat;
    jamieDm = chats.find((chat) => !chat.group && chat.members[0] === JAMIE) as Chat;
    studio = newChat("Studio Northstar", true, [MAYA, JAMIE, DAVID]);
    crew = newChat("Trail Crew", true, [MAYA, JAMIE, DAVID]);
    chats.push(studio, crew);
    welcome = say(studio, "self", oldDay + 9 * 60 * MINUTE_MS, "Welcome to the studio chat");
    say(studio, MAYA, oldDay + 9 * 60 * MINUTE_MS + 30_000, "Glad to be here");
    say(crew, JAMIE, oldDay + 10 * 60 * MINUTE_MS, "Boots are in the shed");
    await push(renderChats(platform, chats));
    await journaled(sourceId);
    mayaId = await personOf(mayaDm, MAYA.name);
    jamieId = await personOf(jamieDm, JAMIE.name);

    // ── The watches people ask for ─────────────────────────────────────────
    const notSystem = has("system") ? { flags: { forbidden: ["system"] } } : {};
    await install("every-message", itemWatch("", source, notSystem));
    await install("from-maya", itemWatch("", source, { author: { person: mayaId } }));
    await install("replies-to-me", itemWatch("", source, { replyTo: "self" }));
    await install("any-reply", itemWatch("", source, { replyTo: "any" }));
    await install(
      "studio-invoice",
      itemWatch(
        "",
        source,
        { metadata: [named("Studio Northstar")] },
        { recall: { lexical: { terms: ["invoice"], match: "token", exact: true } } },
      ),
    );
    await install(
      "maya-late",
      itemWatch(
        "",
        source,
        { author: { person: mayaId } },
        {
          recall: { lexical: { terms: ["late"], match: "token" } },
          judge: { proposition: `Maya says she will be late (${key})`, output_schema: {} },
        },
      ),
    );
    await install(
      "deposit",
      itemWatch(
        "",
        source,
        {},
        { recall: { lexical: { terms: ["deposit"], match: "token", exact: true } } },
      ),
    );
    await install(
      "locksmith-messages",
      itemWatch(
        "",
        source,
        {},
        { recall: { lexical: { terms: ["locksmith"], match: "token", exact: true } } },
      ),
    );
    await install("locksmith-documents", documentWatch("", source, "locksmith"));
    await install("burst", {
      nodes: [
        itemNode(
          source,
          { metadata: [named("Trail Crew")], author: { isSelf: false } },
          { output_map: { item: "$e.item.id", author: "$e.item.author.personId" } },
        ),
        {
          id: "burst",
          type: "stateful.persistence",
          inputs: { message: { role: "arm", key: { author: "coalesce(.author, 'unknown')" } } },
          duration: "10 minutes",
          min_events: 3,
          output_map: { author: "$n.message.author" },
        },
      ],
      sink: { input: "burst", output_map: { author: "$n.burst.author" } },
    });
    if (platform.groupField) {
      await install(
        "from-maya-direct",
        itemWatch("", source, { author: { person: mayaId }, metadata: inGroup(false) }),
      );
      await install(
        "direct-to-me",
        itemWatch("", source, { author: { isSelf: false }, metadata: inGroup(false) }),
      );
    }
    if (has("mentionsSelf")) {
      await install(
        "mentions-me",
        itemWatch("", source, { flags: { required: ["mentionsSelf"] }, metadata: inGroup(true) }),
      );
    }
    if (has("automated")) {
      await install(
        "people-only",
        itemWatch("", source, {
          author: { isSelf: false },
          flags: { forbidden: has("system") ? ["automated", "system"] : ["automated"] },
        }),
      );
      await install("bots-only", itemWatch("", source, { flags: { required: ["automated"] } }));
    }
    if (has("system")) {
      await install("notices", itemWatch("", source, { flags: { required: ["system"] } }));
      await install(
        "notice-words",
        itemWatch(
          "",
          source,
          {},
          { recall: { lexical: { terms: ["joined"], match: "token", exact: true } } },
        ),
      );
    }
    await json(`/admin/watch/watches/${watch("replies-to-me")}/delivery`, {
      method: "PUT",
      body: JSON.stringify({ kind: "omnesis-notify" }),
    });

    // ── The afternoon, first tick ──────────────────────────────────────────
    m.around = say(mayaDm, MAYA, at(1), "Are you around this afternoon");
    m.yes = say(mayaDm, "self", at(2), "Yes, after three");
    m.locksmith1 = say(mayaDm, MAYA, at(3), "The locksmith comes at nine");

    m.jamieLate = say(studio, JAMIE, at(4), "I am running late, the tram is stuck");
    m.cake = say(studio, MAYA, at(5), "Not too late to order the cake");
    m.mayaLate = say(studio, MAYA, at(6), "Sorry, I will be late by ten minutes");
    m.invoiceAsk = say(studio, DAVID, at(7), "Please send the invoice for the kiln repair");
    m.sending = say(studio, MAYA, at(8), "Sending it tonight", { replyTo: m.invoiceAsk.n });
    m.invoiceSent = say(studio, "self", at(9), "The invoice went out this morning");
    m.unlock = say(studio, JAMIE, at(10), "Can you unlock the store room", {
      mentionsSelf: true,
    });
    m.notice = say(studio, "system", at(11), "Sarah Mendez joined the chat");
    if (has("automated")) {
      m.bot = say(studio, { bot: "Standup Bot" }, at(12), "Daily summary: three tasks open");
    }
    m.thanks = say(studio, DAVID, at(13), "Thanks for the welcome", { replyTo: welcome.n });

    m.venue = say(jamieDm, JAMIE, at(14), "The invoice for the venue is paid");
    m.great = say(jamieDm, "self", at(15), "Great");
    m.anything = say(jamieDm, JAMIE, at(16), "Anything else you need", { replyTo: m.great.n });
    await pushDays(mayaDm, studio, jamieDm);
    await journaled(sourceId);

    // ── Second tick: the same days with more in them, and a busy few minutes ─
    m.locksmith2 = say(mayaDm, MAYA, at(20), "Call the locksmith if the door sticks");
    m.balance = say(studio, MAYA, at(21), "The balance is due on Friday");
    m.refundable = say(studio, JAMIE, at(22), "The deposit is refundable");
    // Jamie: three inside four minutes. David: three across half an hour.
    // Maya: two, with the owner's own message between them.
    m.j1 = say(crew, JAMIE, at(60), "Trail is washed out past the bridge");
    m.d1 = say(crew, DAVID, at(60.5), "I can bring the saw");
    m.y1 = say(crew, MAYA, at(61), "Is the ford passable");
    m.own = say(crew, "self", at(61.5), "I will check on my way");
    m.j2 = say(crew, JAMIE, at(62), "Bring rope as well");
    m.y2 = say(crew, MAYA, at(63), "Leaving in ten");
    m.j3 = say(crew, JAMIE, at(64), "And the first aid kit");
    m.d2 = say(crew, DAVID, at(75), "Saw is in the van");
    m.d3 = say(crew, DAVID, at(90), "Parked at the trailhead");
    await pushDays(mayaDm, studio, crew);
    await journaled(sourceId);

    // ── Third and fourth ticks: edits ──────────────────────────────────────
    m.balance.words = "The deposit and the balance are due on Friday";
    m.balance.edited = true;
    m.refundable.words = "The deposit is fully refundable";
    m.refundable.edited = true;
    await pushDays(studio);
    await journaled(sourceId);
    m.balance.words = "The deposit and the balance are both due on Friday";
    await pushDays(studio);
    await journaled(sourceId);

    // Every message of the afternoon has been evaluated once this watch has them all.
    await awaitFiredItems(
      json,
      watch("every-message"),
      ids((message) => message.from !== "system"),
      `${key} every-message`,
      240_000,
    );
  }, 600_000);

  afterAll(async () => {
    for (const id of watches.values()) {
      await json(`/admin/watch/watches/${id}`, { method: "DELETE" }).catch(() => undefined);
    }
  }, 60_000);

  test("the source's profile declares the flags its messages carry", async () => {
    const ontology = await json<{
      sources: {
        sourceId: string;
        profile: { items?: { noun: string; flags: string[] } };
      }[];
    }>("/admin/watch/ontology");
    const declared = ontology.sources.find((entry) => entry.sourceId === source);
    expect(declared, `${source} is not in the ontology`).toBeDefined();
    expect(declared?.profile.items?.noun).toBe("message");
    expect([...(declared?.profile.items?.flags ?? [])].sort()).toEqual([...platform.flags].sort());
  });

  test("history never fires a watch that reads the whole journal", async () => {
    const history = new Set(
      chats.flatMap((chat) =>
        chat.messages.filter((message) => message.at < live).map((message) => idOf(chat, message)),
      ),
    );
    expect(history.size).toBeGreaterThan(40);
    expect(
      itemEvents(watchDb, sourceId).filter((event) => history.has(event.item.id)),
      "a message of the history was journaled as news",
    ).toEqual([]);
    for (const [name, id] of watches) {
      const fired = (await firedItemIds(json, id)).filter((item) => history.has(item));
      expect(fired, `${key} ${name} fired on history`).toEqual([]);
    }
  });

  test("every new message fires a watch on all messages once, edits included", async () => {
    await firedExactly(
      "every-message",
      ids((message) => message.from !== "system"),
    );
  });

  test("tell me when Maya messages me: hers, in a direct chat and in groups, nobody else's", async () => {
    const expected = ids((message) => message.from === MAYA);
    expect(expected).toContain(idOf(mayaDm, m.around as ChatMessage));
    expect(expected).toContain(idOf(studio, m.mayaLate as ChatMessage));
    expect(expected).not.toContain(idOf(mayaDm, m.yes as ChatMessage));
    await firedExactly("from-maya", expected);
  });

  test.runIf(platform.groupField !== null)(
    "a watch on direct chats leaves the same person's group messages alone",
    async () => {
      await firedExactly(
        "from-maya-direct",
        ids((message, chat) => message.from === MAYA && !chat.group),
      );
      await firedExactly(
        "direct-to-me",
        ids((message, chat) => !chat.group && message.from !== "self"),
      );
    },
  );

  test.runIf(has("mentionsSelf"))("a mention of the owner in a group fires", async () => {
    await firedExactly("mentions-me", [idOf(studio, m.unlock as ChatMessage)]);
  });

  test("a reply to the owner fires, also when the answered message is in another day", async () => {
    const expected = ids((message, chat) => parentOf(chat, message)?.from === "self");
    expect(expected).toEqual(
      [idOf(studio, m.thanks as ChatMessage), idOf(jamieDm, m.anything as ChatMessage)].sort(),
    );
    await firedExactly("replies-to-me", expected);
    await firedExactly(
      "any-reply",
      ids((message) => message.replyTo !== undefined),
    );

    // The reply names the message it answers, in the older day's document.
    const today = await readDocument(studio, utcDay(live));
    const reply = today.items?.find((item) => item.id === idOf(studio, m.thanks as ChatMessage));
    expect(reply?.flags).toContain("repliesToSelf");
    expect(reply?.parent).toMatchObject({
      id: idOf(studio, welcome),
      documentId: documentId(
        harness.getDbPath(),
        sourceId,
        dayExternalId(platform, studio, utcDay(welcome.at)),
      ),
    });
  });

  test("a word asked of one chat's messages matches the messages that say it, not their neighbours", async () => {
    const expected = [
      idOf(studio, m.invoiceAsk as ChatMessage),
      idOf(studio, m.invoiceSent as ChatMessage),
    ].sort();
    await firedExactly("studio-invoice", expected);

    // The day's body says "invoice" around messages that do not: the reply
    // quoting the request where the platform shows a quote, and the next line.
    const document = await readDocument(studio, utcDay(live));
    const sending = document.items?.find(
      (item) => item.id === idOf(studio, m.sending as ChatMessage),
    );
    expect(document.content.slice(sending?.textStart, sending?.textEnd)).toBe("Sending it tonight");
    expect(document.content).toContain("invoice");
  });

  test("a judged question is asked of the message's own words, with its neighbours as context only", async () => {
    await firedExactly("maya-late", [idOf(studio, m.mayaLate as ChatMessage)]);
    const asked = judge.asked.filter((entry) => entry.proposition.includes(`(${key})`));
    expect(asked.map((entry) => entry.text).sort()).toEqual(
      [(m.cake as ChatMessage).words, (m.mayaLate as ChatMessage).words].sort(),
    );
    const cake = asked.find((entry) => entry.text === (m.cake as ChatMessage).words);
    expect(cake?.matched).toBe(false);
    expect(cake?.writtenBy).toContain("Maya");
    // Jamie's "running late" sits right above it: shown, and not what was asked about.
    expect(cake?.context.join("\n")).toContain((m.jamieLate as ChatMessage).words);
  });

  test.runIf(has("automated"))("a bot's messages are told from people's", async () => {
    await firedExactly(
      "people-only",
      ids((message) => message.from !== "self" && message.from !== "system" && !isBot(message)),
    );
    await firedExactly("bots-only", [idOf(studio, m.bot as ChatMessage)]);
  });

  test.runIf(has("system"))(
    "a system notice is an item no watch about people or words fires on",
    async () => {
      const notice = idOf(studio, m.notice as ChatMessage);
      await firedExactly("notices", [notice]);
      await firedExactly("notice-words", []);
      for (const name of ["from-maya", "replies-to-me", "every-message", "studio-invoice"]) {
        expect(await firedItemIds(json, watch(name)), `${key} ${name}`).not.toContain(notice);
      }
    },
  );

  test("an edit fires only when the message newly matches, and never a second time", async () => {
    const expected = [
      idOf(studio, m.balance as ChatMessage),
      idOf(studio, m.refundable as ChatMessage),
    ].sort();
    await firedExactly("deposit", expected);
    const edits = itemEvents(watchDb, sourceId).filter((event) => event.item.change === "edited");
    expect(
      edits.filter((event) => event.item.id === idOf(studio, m.balance as ChatMessage)),
      "both edits of the message were journaled",
    ).toHaveLength(2);
    expect(await firingsOf(json, watch("deposit"))).toHaveLength(2);
  });

  test("two matching messages in one day fire a message watch twice and a document watch once", async () => {
    await firedExactly("locksmith-messages", [
      idOf(mayaDm, m.locksmith1 as ChatMessage),
      idOf(mayaDm, m.locksmith2 as ChatMessage),
    ]);
    const day = documentId(
      harness.getDbPath(),
      sourceId,
      dayExternalId(platform, mayaDm, utcDay(live)),
    );
    const firings = await firingsOf(json, watch("locksmith-documents"));
    expect(firings.map((firing) => firing.documents.map((document) => document.id))).toEqual([
      [day],
    ]);
  });

  test("three messages from one person inside ten minutes fire once, for that person", async () => {
    await firedExactly("burst", [idOf(crew, m.j3 as ChatMessage)]);
    const [firing] = await firingsOf(json, watch("burst"));
    expect(firing?.payload).toMatchObject({ author: jamieId });
  });

  test("a firing names the message, who wrote it, when, and where it is", async () => {
    const message = m.around as ChatMessage;
    const id = idOf(mayaDm, message);
    const firing = (await firingsOf(json, watch("from-maya"))).find((each) =>
      (each.items ?? []).some((item) => item.id === id),
    );
    const day = documentId(
      harness.getDbPath(),
      sourceId,
      dayExternalId(platform, mayaDm, utcDay(live)),
    );
    expect(firing?.items).toHaveLength(1);
    const item = firing?.items?.[0];
    expect(item).toMatchObject({ id, docId: day, author: "Maya Reeves" });
    expect(Date.parse(item?.at ?? "")).toBe(message.at);
    expect(item?.excerpt).toContain(message.words);
    expect(firing?.payload).toMatchObject({ item: id, doc: day });

    // The pair a link to the message is built from opens that message.
    const document = await json<DocumentView>(`/documents/${item?.docId}`);
    expect(document.itemNoun).toBe("message");
    const stored = document.items?.find((each) => each.id === item?.id);
    expect(stored?.author?.personId).toBe(mayaId);
    expect(stored?.author?.isSelf ?? false).toBe(false);
    expect(document.content.slice(stored?.textStart, stored?.textEnd)).toBe(message.words);
  });

  test("a notification carries the document and the message it is about", async () => {
    // A push wakes the phone, which collects the notification from the gateway.
    const collect = async (): Promise<string[]> => {
      const headers = {
        authorization: `Bearer ${phone.authToken}`,
        "content-type": "application/json",
      };
      for (let round = 0; round < 20; round += 1) {
        const response = await fetch(`${harness.gatewayUrl}/notifications/claim`, {
          method: "POST",
          headers,
          body: "{}",
        });
        if (response.status !== 200) break;
        const delivery = (await response.json()) as { id: string };
        claimed.push(JSON.stringify(delivery));
        await fetch(`${harness.gatewayUrl}/notifications/confirm`, {
          method: "POST",
          headers,
          body: JSON.stringify({ id: delivery.id }),
        });
      }
      return claimed;
    };
    expect(harness.getApnsPushes().length).toBeGreaterThan(0);
    for (const [chat, message] of [
      [studio, m.thanks],
      [jamieDm, m.anything],
    ] as const) {
      const id = idOf(chat, message as ChatMessage);
      const day = documentId(
        harness.getDbPath(),
        sourceId,
        dayExternalId(platform, chat, utcDay(live)),
      );
      const about = await until(
        `a notification about ${id}`,
        async () =>
          (await collect()).filter((delivery) =>
            delivery.includes(`"itemId":${JSON.stringify(id)}`),
          ),
        (found) => found.length > 0,
        60_000,
      );
      expect(about).toHaveLength(1);
      expect(about[0]).toContain(`"docId":"${day}"`);
      expect(about[0]).toContain(`"watchId":"${watch("replies-to-me")}"`);
    }
  }, 180_000);

  test("a watch asking for a flag the source never sets is refused", async () => {
    for (const flag of ALL_FLAGS.filter((each) => !has(each))) {
      expect(
        await refusalCodes(
          json,
          itemWatch(`${key}-undeclared-flag`, source, { flags: { required: [flag] } }),
        ),
        `${key} accepted a watch on ${flag}`,
      ).toContain("ITEM_FLAG_UNDECLARED");
    }
  });
});

describe("a busy day", () => {
  test("five hundred messages with seven matches fire exactly seven times", async () => {
    const platform = PLATFORMS.slack;
    const sourceId = sourceIdOf(platform);
    const random = seeded(7);
    const volunteers = newChat("Open Studio Volunteers", true, [MAYA, JAMIE, DAVID]);
    const matching = new Set<number>();
    while (matching.size < 7) matching.add(Math.floor(random() * 500));
    const id = await addWatch(
      json,
      itemWatch(
        "busy-refund",
        platform.sourceType,
        { metadata: [{ path: platform.chatNameField, op: "eq", value: volunteers.name }] },
        { recall: { lexical: { terms: ["refund"], match: "token", exact: true } } },
      ),
    );
    const expected: string[] = [];
    try {
      // The day arrives as a sync delivers a busy day: re-sent, each time longer.
      for (let tick = 0; tick < 5; tick += 1) {
        for (let index = tick * 100; index < (tick + 1) * 100; index += 1) {
          const from = [MAYA, JAMIE, DAVID][Math.floor(random() * 3)] ?? MAYA;
          const message = say(
            volunteers,
            from,
            live + 95 * MINUTE_MS + index * 2_000,
            matching.has(index)
              ? `Shift ${index}: one refund to hand out at the desk`
              : `Shift ${index}: desk is covered and the urn is on`,
          );
          if (matching.has(index)) expected.push(platform.itemId(volunteers, message));
        }
        await push(renderDay(platform, volunteers, utcDay(live)));
      }
      expect(renderDay(platform, volunteers, utcDay(live))).toHaveLength(1);
      await until(
        "all five hundred messages to be journaled",
        () =>
          itemEvents(watchDb, sourceId).filter(
            (event) =>
              event.item.change === "added" &&
              event.item.id.startsWith(`${platform.chatId(volunteers)}:`),
          ).length,
        (count) => count >= 500,
        300_000,
      );
      await awaitFiredItems(json, id, expected, "the busy day's watch", 180_000);
      await awaitEvaluated(json, id, 180_000);
      expect(await firedItemIds(json, id)).toEqual([...expected].sort());
      const journaledIds = itemEvents(watchDb, sourceId)
        .filter((event) => event.item.id.startsWith(`${platform.chatId(volunteers)}:`))
        .map((event) => event.item.id);
      expect(new Set(journaledIds).size, "a message was journaled twice").toBe(journaledIds.length);
      expect(journaledIds).toHaveLength(500);
      const day = documentId(
        harness.getDbPath(),
        sourceId,
        dayExternalId(platform, volunteers, utcDay(live)),
      );
      for (const firing of await firingsOf(json, id)) {
        expect(firing.items?.map((item) => item.docId)).toEqual([day]);
      }
    } finally {
      await json(`/admin/watch/watches/${id}`, { method: "DELETE" }).catch(() => undefined);
    }
  }, 600_000);
});
