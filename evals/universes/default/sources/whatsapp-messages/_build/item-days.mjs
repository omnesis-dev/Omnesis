#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Generates the WhatsApp day entries that exercise per-message items: a group
 * chat and a one-to-one chat over several days, with runs of messages from one
 * sender, replies within a day and across days, a mention of the owner, an
 * edited and a deleted message, a voice note, captioned media, a system line,
 * emoji / CJK / right-to-left text, and one busy day of several hundred
 * messages.
 *
 * The entries are written at the end of `messages.json` in the `default` and
 * `e2e-minimal` universes; every entry before them is left byte-for-byte as it
 * is. Everything is invented and derived from fixed tables, so a re-run writes
 * the same bytes.
 *
 * Re-run:
 *   node evals/universes/default/sources/whatsapp-messages/_build/item-days.mjs
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as prettier from "prettier";

const HERE = dirname(fileURLToPath(import.meta.url));
const UNIVERSES = join(HERE, "..", "..", "..", "..");
const TARGETS = ["default", "e2e-minimal"].map((universe) =>
  join(UNIVERSES, universe, "sources", "whatsapp-messages", "messages.json"),
);

/** Every generated entry's `externalId` starts with this. */
const PREFIX = "synth-whatsapp-items-";

/** A cast member's name, read from the universe so no name is spelled here. */
const cast = JSON.parse(readFileSync(join(UNIVERSES, "default", "cast.json"), "utf-8"));
const nameOf = (id) => cast.people.find((person) => person.id === id).name;

const CHOIR = {
  chatId: "chat_items_choir",
  chatTitle: "Choir",
  counterparty: "p_jane",
  participants: ["p_jane", "p_alex", "p_emma"],
};
const CAROL = { chatId: "chat_carol", chatTitle: nameOf("p_carol"), counterparty: "p_carol" };

function day(chat, suffix, date, messages) {
  return {
    externalId: `${PREFIX}${suffix}`,
    ...chat,
    date,
    messages: messages.map(({ time, ...rest }) => ({ at: `${date}T${time}:00Z`, ...rest })),
  };
}

const choirDays = [
  day(CHOIR, "choir-1", "2025-11-03", [
    {
      id: "choir-0101",
      from: "p_jane",
      time: "07:02",
      text: "Saturday rehearsal: all of part two, meet 18:30 at the hall side door.",
    },
    {
      id: "choir-0102",
      from: "p_jane",
      time: "07:03",
      text: "Bring a pencil, we are marking the breathing spots.",
    },
    { id: "choir-0103", from: "p_jane", time: "07:05", text: "And coins for the car park." },
    { id: "choir-0104", from: "self", time: "07:20", text: "I can bring the spare black folders." },
    {
      id: "choir-0105",
      from: "p_alex",
      time: "07:41",
      text: "@John can you also bring the printed alto parts?",
      mentionsSelf: true,
    },
    {
      id: "choir-0106",
      from: "p_emma",
      time: "08:10",
      text: "Count me in, I will be at the side door by 18:20.",
      edited: true,
    },
    {
      id: "choir-0107",
      from: "p_alex",
      time: "08:12",
      text: "Wrong chat, sorry.",
      deleted: true,
    },
    {
      id: "choir-0108",
      from: "self",
      time: "08:30",
      text: "The group description was changed",
      system: true,
    },
    {
      id: "choir-0109",
      from: "p_emma",
      time: "08:44",
      text: "Quick one: the caretaker locks up at nine, so we need the chairs stacked by quarter to.",
      media: { kind: "voice", seconds: 14 },
    },
    {
      id: "choir-0110",
      from: "p_alex",
      time: "09:01",
      text: "Seating plan with the two new tenors marked.",
      media: { kind: "image", filename: "seating-plan.jpg" },
    },
  ]),
  day(CHOIR, "choir-2", "2025-11-04", [
    {
      id: "choir-0201",
      from: "p_jane",
      time: "06:55",
      text: "Yes please, three folders if you have them.",
      replyTo: "choir-0104",
    },
    { id: "choir-0202", from: "self", time: "07:10", text: "Three it is.", replyTo: "choir-0201" },
    {
      id: "choir-0203",
      from: "p_emma",
      time: "07:12",
      text: "🎶✨ ready!! 明日は晴れるといいね",
    },
    {
      id: "choir-0204",
      from: "p_alex",
      time: "07:15",
      text: "مرحبا بالجميع — see you at the side door",
    },
    {
      id: "choir-0205",
      from: "p_emma",
      time: "07:18",
      text: "What was that about?",
      replyTo: "choir-0107",
    },
    {
      id: "choir-0206",
      from: "p_alex",
      time: "07:30",
      text: "",
      media: { kind: "document", filename: "choir-consent-form.pdf" },
    },
    {
      id: "choir-0207",
      from: "p_jane",
      time: "07:31",
      text: "Sign the consent form before Saturday please 🙏",
      replyTo: "choir-0206",
    },
  ]),
  day(CHOIR, "choir-3", "2025-11-05", [
    { id: "choir-0301", from: "p_emma", time: "18:02", text: "Form signed and sent back." },
    {
      id: "choir-0302",
      from: "self",
      time: "18:05",
      text: "Same here. Folders and alto parts are packed.",
    },
    {
      id: "choir-0303",
      from: "p_alex",
      time: "18:09",
      text: "John, does the 18:30 start still work for you?",
      mentionsSelf: true,
      replyTo: "choir-0302",
    },
    { id: "choir-0304", from: "self", time: "18:11", text: "It does. 18:30 sharp." },
  ]),
];

// ── The busy day: concert-day chatter, built from fixed tables ──────────────────

const BUSY_SENDERS = ["p_jane", "p_alex", "p_emma", "self", "p_jane", "p_jane", "p_alex"];
const LANDMARKS = [
  "the stage door",
  "the green room",
  "the choir stalls",
  "the lobby",
  "the car park",
  "the organ loft",
  "the side aisle",
  "the box office",
];
const REMARKS = [
  "Standing by at {place}, all quiet.",
  "The water jugs at {place} are empty, bring your own bottle.",
  "It is draughty near {place}.",
  "Who has the spare black folders? I am near {place}.",
  "Cue {n} goes at minute {sec}, watch from {place}.",
  "Photo call at {place}, smile when you pass.",
  "The usher says the floor is wet around {place}.",
  "Line up at {place} in ten minutes.",
];
const BUSY_COUNT = 320;

function busyDay() {
  const messages = [];
  for (let n = 1; n <= BUSY_COUNT; n += 1) {
    const minutes = 8 * 60 + n * 2;
    const time = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
    const text = REMARKS[(n * 5) % REMARKS.length]
      .replace("{place}", LANDMARKS[(n * 3) % LANDMARKS.length])
      .replace("{n}", String(n))
      .replace("{sec}", String((n * 7) % 60).padStart(2, "0"));
    const message = {
      id: `choir-busy-${String(n).padStart(3, "0")}`,
      from: BUSY_SENDERS[n % BUSY_SENDERS.length],
      time,
      text,
    };
    // A reply every 40th message to the one ten before it, a mention of the
    // owner every 97th, an edit every 113th.
    if (n % 40 === 0) message.replyTo = `choir-busy-${String(n - 10).padStart(3, "0")}`;
    if (n % 97 === 0) {
      message.text = `${text} (@John)`;
      message.mentionsSelf = true;
    }
    if (n % 113 === 0) message.edited = true;
    messages.push(message);
  }
  return day(CHOIR, "choir-busy", "2025-11-08", messages);
}

const carolDays = [
  day(CAROL, "carol-1", "2025-11-03", [
    {
      id: "carol-0101",
      from: "self",
      time: "18:02",
      text: "Did the tuner send the bill for the piano?",
    },
    { id: "carol-0102", from: "p_carol", time: "18:05", text: "Not yet, he said tomorrow." },
    {
      id: "carol-0103",
      from: "p_carol",
      time: "18:06",
      text: "I will forward it as soon as it lands.",
    },
    {
      id: "carol-0104",
      from: "p_carol",
      time: "18:09",
      text: "Also he thinks the middle pedal has one more year in it, no need to replace it yet.",
      media: { kind: "voice", seconds: 21 },
    },
  ]),
  day(CAROL, "carol-2", "2025-11-04", [
    {
      id: "carol-0201",
      from: "p_carol",
      time: "09:15",
      text: "It came: 84.50 for the tuning and 12 for the felt.",
      replyTo: "carol-0101",
    },
    {
      id: "carol-0202",
      from: "self",
      time: "09:20",
      text: "Perfect, sending my half now.",
      replyTo: "carol-0201",
    },
    {
      id: "carol-0203",
      from: "p_carol",
      time: "09:24",
      text: "Thanks! Received 48.25.",
      edited: true,
    },
    { id: "carol-0204", from: "p_carol", time: "09:25", text: "Oops, typo above.", deleted: true },
    {
      id: "carol-0205",
      from: "p_carol",
      time: "09:31",
      text: "Photo of the receipt for your records.",
      media: { kind: "image", filename: "piano-tuning-receipt.jpg" },
    },
  ]),
  day(CAROL, "carol-3", "2025-11-05", [
    {
      id: "carol-0301",
      from: "p_carol",
      time: "20:40",
      text: "Duets on Sunday? 🎹 日曜日 / الأحد",
    },
    {
      id: "carol-0302",
      from: "self",
      time: "20:44",
      text: "Yes, 3pm at yours.",
      replyTo: "carol-0301",
    },
    { id: "carol-0303", from: "p_carol", time: "20:45", text: "👍🏽" },
  ]),
];

const generated = [...choirDays, busyDay(), ...carolDays];

/** One entry as a two-space-indented member of the top-level array. */
function renderEntry(entry) {
  return JSON.stringify(entry, null, 2)
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

for (const path of TARGETS) {
  const text = readFileSync(path, "utf-8");
  const firstGenerated = text.indexOf(`,\n  {\n    "externalId": "${PREFIX}`);
  const kept = firstGenerated >= 0 ? text.slice(0, firstGenerated) : text.replace(/\s*\]\s*$/, "");
  if (!kept.trimStart().startsWith("[") || JSON.parse(`${kept}\n]`).length === 0) {
    throw new Error(`${path}: expected a non-empty JSON array of day entries`);
  }
  const next = `${kept},\n${generated.map(renderEntry).join(",\n")}\n]\n`;
  // The repository's formatter decides the final layout, so the files pass its
  // check; entries it has already laid out come through unchanged.
  const options = await prettier.resolveConfig(path);
  writeFileSync(path, await prettier.format(next, { ...options, filepath: path }));
  console.log(`${path}: ${JSON.parse(readFileSync(path, "utf-8")).length} entries`);
}
