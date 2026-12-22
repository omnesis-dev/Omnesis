#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
/**
 * Benchmark for a page of the source filter's picker, on an invented store.
 *
 *   node --import tsx scripts/bench-filter-person-options.mjs \
 *     --people 40000 --records-per-person 2 --body-bytes 4096 --runs 5
 *
 * It builds an encrypted store under the system temp directory and deletes it
 * on exit. `--store DIR` keeps the store there and reuses it on the next run,
 * so two checkouts can be measured on the same rows. Never point it at a live
 * config directory.
 *
 * `--names all` first stores the names of every record, as the gateway's
 * background pass does, `--names half` those of every other record, and
 * `--names none` leaves them for that pass, as an upgrade does. Each works on
 * its own copy of the store. Without it the store is read as it is, which is
 * how a build that keeps no names is compared. With `--unnamed` no record
 * gives an address-only person a name, so every search reads all of theirs.
 *
 * The directory holds `--people` people. Three in five are known only by an
 * address, one in ten has a second identity merged into it, and half take part
 * in the measured account; the others belong to another account. Half of the
 * address-only people are named by their records. A chat-like account has no
 * participants of its own and takes its people from a 5,000-member list, and
 * a label list of 20,000 entries covers the pages that hold no people. Four
 * mailing-list addresses, which no filter can name, are on every record of the
 * measured account, as they are in a mailbox.
 *
 * A worker runs the production uncounted page read on a read-only handle, as
 * the gateway's io worker does; the parent measures the round trip and its own
 * event-loop delay. Building the store is outside the timing, and so are the
 * asynchronous counts, HTTP admission and the queue in front of the worker.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

process.env.OMNESIS_LOG_LEVEL ??= "error";

/** An invented store has no secret to keep; a fixed key lets a kept one be reopened. */
const KEY = Buffer.alloc(32, 7);
/** The gateway's default page cache of a read handle. */
const CACHE_BYTES = 256 * 1024 * 1024;
const LEDGER = "ledger:fixture";
const PARLEY = "parley:fixture";
const OTHER = "ledger:elsewhere";
const LABELS = 20_000;
const ROSTER = 5_000;
const MAILING_LISTS = 4;

const address = (index) => `contact${index}@mail${index % 40}.example.org`;
const isAddressOnly = (index) => index % 5 < 3;
const isParticipant = (index) => index % 4 < 2;
const isNamedByRecord = (index) => index % 3 > 0;

function scenarios(people) {
  // One person of each kind, near the end of the directory.
  const last = (matches) => {
    for (let index = people - 1; index >= 0; index--) if (matches(index)) return index;
    throw Error("The directory is too small");
  };
  const participant = (index) => isParticipant(index);
  const named = last((index) => participant(index) && !isAddressOnly(index));
  const learned = last(
    (index) => participant(index) && isAddressOnly(index) && isNamedByRecord(index),
  );
  const field = "$people";
  return [
    ["browse", { sourceId: LEDGER, field }],
    ["browse, 5 pages", { sourceId: LEDGER, field, pages: 5 }],
    ["many matches", { sourceId: LEDGER, field, q: "participant" }],
    ["many matches, 5 pages", { sourceId: LEDGER, field, q: "participant", pages: 5 }],
    ["many directory names, 5 pages", { sourceId: LEDGER, field, q: "member", pages: 5 }],
    ["short text", { sourceId: LEDGER, field, q: "wo" }],
    ["one name", { sourceId: LEDGER, field, q: `Member ${named} of` }],
    ["one learned name", { sourceId: LEDGER, field, q: `Participant ${learned} of` }],
    ["one address", { sourceId: LEDGER, field, q: address(learned) }],
    ["no match", { sourceId: LEDGER, field, q: "nobody by this name" }],
    ["list members, browse", { sourceId: PARLEY, field }],
    ["list members, no match", { sourceId: PARLEY, field, q: "nobody by this name" }],
    ["labels, no match", { sourceId: LEDGER, field: "extra.labelIds", q: "nothing" }],
  ];
}

async function build(
  path,
  { people, "records-per-person": records, "body-bytes": bytes, unnamed },
) {
  const { createDatabase } = await import("../packages/gateway/src/db.ts");
  const { LEDGER_PROFILE, PARLEY_PROFILE, publishList, publishProfile } =
    await import("../packages/gateway/src/access/filter-test-utils.ts");
  const db = createDatabase(path, { encryptionKey: KEY });
  db.pragma("synchronous = OFF");
  db.prepare(
    "INSERT INTO devices(id,name,kind,paired_at) VALUES('fixture-device','Fixture','collector',1)",
  ).run();
  for (const id of [LEDGER, PARLEY, OTHER])
    db.prepare(
      "INSERT INTO sources(id,type,account_id,device_id,created_at,updated_at) VALUES(?,?,?,'fixture-device',1,1)",
    ).run(id, ...id.split(":"));
  publishProfile(db, "ledger", 5, LEDGER_PROFILE);
  publishProfile(db, "parley", 1, {
    ...PARLEY_PROFILE,
    personFilter: { ...PARLEY_PROFILE.personFilter, identifiers: ["email", "phone"] },
  });
  publishList(
    db,
    { sourceId: LEDGER, field: "extra.labelIds" },
    Array.from({ length: LABELS }, (_, index) => ({ id: `L${index}`, label: `Label ${index}` })),
  );
  publishList(db, { sourceId: PARLEY, field: "extra.chatId" }, [
    {
      id: "everyone",
      label: "Everyone",
      members: Array.from({ length: Math.min(ROSTER, people) }, (_, index) => ({
        type: "email",
        value: address(index),
      })),
    },
  ]);
  const person = db.prepare(
    `INSERT INTO people(id,canonical_name,merged_into,source,first_seen,last_seen,created_at,updated_at)
     VALUES(?,?,?,'fixture','now','now','now','now')`,
  );
  const alias = db.prepare(
    "INSERT INTO person_aliases(id,person_id,alias,alias_type,created_at) VALUES(?,?,?,?,'now')",
  );
  const document = db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,
       source_created_at,source_updated_at,ingested_at,updated_at,source_version)
     VALUES(@id,@source,@source,@id,'Record',@content,'',@metadata,'now','now','now','now',5)`,
  );
  const membership = db.prepare(
    "INSERT INTO document_people(document_id,person_id,role,source_id) VALUES(?,?,'sender',?)",
  );
  const content = "lorem ipsum ".repeat(Math.ceil(bytes / 12)).slice(0, bytes);
  for (let list = 0; list < MAILING_LISTS; list++)
    person.run(`list-${list}`, `all${list}@lists.example.org`, null);
  for (let from = 0; from < people; from += 5_000)
    db.transaction(() => {
      for (let index = from; index < Math.min(people, from + 5_000); index++) {
        const id = `person-${index}`;
        const bare = isAddressOnly(index);
        const name = `Member ${index} of the workshop`;
        person.run(id, bare ? address(index) : name, null);
        alias.run(`${id}-address`, id, address(index), "email");
        if (!bare) alias.run(`${id}-name`, id, name, "name");
        if (index % 10 === 0) {
          person.run(`${id}-second`, `Second ${index}`, id);
          alias.run(`${id}-second-address`, `${id}-second`, `second.${address(index)}`, "email");
        }
        const source = isParticipant(index) ? LEDGER : OTHER;
        for (let record = 0; record < records; record++) {
          const mention = { role: "sender", emails: [address(index)] };
          if (!bare || (!unnamed && isNamedByRecord(index)))
            mention.name = bare ? `Participant ${index} of the workshop` : name;
          const documentId = `record-${index}-${record}`;
          document.run({
            id: documentId,
            source,
            content,
            metadata: JSON.stringify({ documentType: "entry", people: [mention], extra: {} }),
          });
          membership.run(documentId, id, source);
          if (source === LEDGER)
            for (let list = 0; list < MAILING_LISTS; list++)
              membership.run(documentId, `list-${list}`, source);
        }
      }
    })();
  db.close();
}

/** The store with the names of all, or every other, record stored, on a copy of `path`. */
async function withNames(path, names) {
  const copy = path.replace(/\.db$/, `-names-${names}.db`);
  if (existsSync(copy)) return copy;
  copyFileSync(path, copy);
  const { createDatabase } = await import("../packages/gateway/src/db.ts");
  const { settleFilterValues } = await import("../packages/gateway/src/access/filter-values.ts");
  const db = createDatabase(copy, { encryptionKey: KEY });
  if (names !== "none") settleFilterValues(db);
  if (names === "half") db.exec("DELETE FROM document_filter_names WHERE seq % 2 = 0");
  db.close();
  return copy;
}

if (isMainThread) {
  const { values } = parseArgs({
    options: {
      people: { type: "string", default: "40000" },
      "records-per-person": { type: "string", default: "2" },
      "body-bytes": { type: "string", default: "4096" },
      runs: { type: "string", default: "5" },
      only: { type: "string" },
      store: { type: "string" },
      unnamed: { type: "boolean", default: false },
      names: { type: "string", default: "as-is" },
    },
  });
  const { store, only, names, unnamed, ...sizes } = values;
  if (!["as-is", "none", "half", "all"].includes(names))
    throw Error("--names takes none, half or all");
  const settings = Object.fromEntries(
    Object.entries(sizes).map(([key, value]) => [key, Number(value)]),
  );
  for (const value of Object.values(settings))
    if (!Number.isSafeInteger(value) || value < 1) throw Error("Expected positive integer sizes");
  if (store) mkdirSync(store, { recursive: true });
  const directory = store ?? mkdtempSync(join(tmpdir(), "omnesis-bench-filter-people-"));
  const { runs, ...shape } = settings;
  const base = join(
    directory,
    `people-${Object.values(shape).join("-")}${unnamed ? "-unnamed" : ""}.db`,
  );
  try {
    if (!existsSync(base)) await build(base, { ...shape, unnamed });
    const path = names === "as-is" ? base : await withNames(base, names);
    const worker = new Worker(new URL(import.meta.url), { workerData: { path } });
    worker.on("error", (error) => {
      throw error;
    });
    const reply = () => new Promise((resolve) => worker.once("message", resolve));
    await reply();
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    let peakRss = 0;
    for (const [name, request] of scenarios(settings.people)) {
      if (only && !name.includes(only)) continue;
      const read = [];
      const roundTrip = [];
      let last;
      for (let run = 0; run < runs; run++) {
        const started = performance.now();
        const answer = reply();
        worker.postMessage(request);
        last = await answer;
        roundTrip.push(performance.now() - started);
        read.push(last.ms);
        peakRss = Math.max(peakRss, last.rss);
      }
      const summary = (samples) => {
        const sorted = samples.toSorted((a, b) => a - b);
        return [sorted[Math.floor(sorted.length / 2)], sorted.at(-1)].map((ms) => ms.toFixed(1));
      };
      console.log(
        JSON.stringify({
          scenario: name,
          readMs: summary(read).join(" / "),
          roundTripMs: summary(roundTrip).join(" / "),
          items: last.items,
          digest: last.digest,
        }),
      );
    }
    delay.disable();
    console.log(
      JSON.stringify({
        ...settings,
        names,
        unnamed,
        peakRssMb: Math.round(peakRss / 1024 / 1024),
        eventLoopWorstMs: Number((delay.max / 1e6).toFixed(1)),
      }),
    );
    await worker.terminate();
  } finally {
    if (!store) rmSync(directory, { recursive: true, force: true });
  }
} else {
  const { openReadOnlyDatabase } = await import("../packages/gateway/src/db.ts");
  const { readSourceFilterOptionsPage } =
    await import("../packages/gateway/src/access/source-filter-editor.ts");
  const db = openReadOnlyDatabase(workerData.path, {
    encryptionKey: KEY,
    cacheSizeBytes: CACHE_BYTES,
  });
  parentPort.on("message", ({ pages = 1, ...request }) => {
    const read = [];
    let cursor;
    const started = performance.now();
    do {
      const result = readSourceFilterOptionsPage(db, { ...request, ...(cursor ? { cursor } : {}) });
      if (!result.ok) throw Error(result.error);
      read.push(result.value);
      cursor = result.value.nextCursor;
    } while (cursor && read.length < pages);
    const ms = performance.now() - started;
    parentPort.postMessage({
      ms,
      items: read.reduce((total, page) => total + page.items.length, 0),
      digest: createHash("sha256").update(JSON.stringify(read)).digest("hex").slice(0, 16),
      rss: process.memoryUsage().rss,
    });
  });
  parentPort.postMessage("ready");
}
