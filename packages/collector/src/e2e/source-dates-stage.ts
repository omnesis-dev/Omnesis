// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the source-date journeys of the apps and the portal find on their gateway:
 *
 *  - `example-mail`, read by one computer, vouches for what it holds and then
 *    stopped days ago, with a watch whose deadline has passed waiting on it.
 *  - `android-call-log` and `android-app-usage`, each fed by two phones, one of which
 *    has sent nothing for weeks: one question to answer each way.
 *
 *   source-dates-stage.ts <gateway url> <config dir>
 *     Puts them in place on an experimental gateway and ends.
 *
 * Nobody can wait two weeks for a phone to be missed, so the dates the gateway
 * keeps of these reports are moved back in its database.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";

const DAY = 24 * 60 * 60 * 1000;
const MAIL = "example-mail";
/** Fed by both phones, each its own part. */
const CARRIED = ["android-call-log", "android-app-usage"];
const WATCH = "Tell me if Jamie has not confirmed";
const DEADLINE_MS = 5_000;

const iso = (at: number) => new Date(at).toISOString();
const idOf = (type: string) => `${type}:local`;

type Call = <T>(path: string, body?: unknown, method?: string) => Promise<T>;

export function caller(url: string, token: string): Call {
  return async <T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw new Error(`${method} ${path}: HTTP ${response.status} ${await response.text()}`);
    }
    return (await response.json()) as T;
  };
}

/** A paired device that feeds `types`. */
export async function device(
  url: string,
  admin: Call,
  input: { name: string; kind: "collector" | "android"; capabilities: object; types: string[] },
): Promise<{ id: string; token: string; call: Call }> {
  const { name, kind, capabilities, types } = input;
  const paired = await admin<{ device: { id: string }; token: string }>("/admin/devices", {
    name,
    kind,
    scopes: ["read", "write:*"],
    capabilities,
  });
  const call = caller(url, paired.token);
  const added = await call<{ errors: Array<{ error: string }> }>(
    "/devices/sources/bulk-upsert-member-config",
    { sources: types.map((type) => ({ type, accountId: "local", config: {}, enabled: true })) },
  );
  if (added.errors.length > 0) throw new Error(added.errors.map((e) => e.error).join("; "));
  return { id: paired.device.id, token: paired.token, call };
}

/** One finished read of the mail, vouched for from its start. */
async function readMail(computer: Call, documents: object[]): Promise<void> {
  const now = iso(Date.now());
  await computer("/documents/with-cursor", {
    providerId: "example",
    sourceId: idOf(MAIL),
    documents: documents.map((document) => ({
      providerId: "example",
      sourceId: idOf(MAIL),
      content: "Can you confirm Thursday?",
      contentHash: "sha256:request",
      metadata: { documentType: "request" },
      sourceCreatedAt: now,
      sourceUpdatedAt: now,
      ...document,
    })),
    cursor: { at: now },
    hasMore: false,
    frontier: { readStartedAt: now, sentAt: now, vouchedThrough: now },
  });
}

async function watchForAReply(admin: Call): Promise<void> {
  await admin("/admin/lab/watches", { enabled: true }, "PUT");
  await admin("/admin/source-document-profiles", {
    entries: [
      {
        sourceType: MAIL,
        outputRevision: 1,
        profile: { documentTypes: ["request", "reply"], personRoles: [], metadataFields: [] },
      },
    ],
  });
  const { fingerprint } = await admin<{ fingerprint: string }>("/admin/watch/ontology");
  const mail = (documentType: string) => ({ source: MAIL, event: ["created"], documentType });
  await admin("/admin/watch/watches", {
    dsl: {
      watch: {
        name: "no-confirmation",
        nl_query: WATCH,
        nodes: [
          {
            id: "asked",
            type: "source.document_event",
            filter: mail("request"),
            output_map: { due_at: "$e.title" },
          },
          { id: "answered", type: "source.document_event", filter: mail("reply") },
          {
            id: "quiet",
            type: "stateful.wait",
            inputs: { asked: { role: "arm" }, answered: { role: "cancel" } },
            until: { timestamp: ".due_at", if_past: "fire_now" },
            on_collision: "reset",
            output_map: { due_at: "$n.asked.due_at" },
          },
        ],
        ontology_fingerprint: fingerprint,
        firing_policy: "stays_active",
        sink: { input: "quiet", output_map: { due: "$n.quiet.due_at" } },
      },
    },
  });
}

interface Status {
  currency?: { heldWatches?: Array<{ name: string }> };
}

export async function stageSourceDates(gateway: {
  url: string;
  token: string;
  dbPath: string;
}): Promise<void> {
  const { url } = gateway;
  const admin = caller(url, gateway.token);
  const computer = await device(url, admin, {
    name: "office computer",
    kind: "collector",
    capabilities: { hostableSourceTypes: [MAIL], sourceFrontiers: { [MAIL]: { vouches: true } } },
    types: [MAIL],
  });
  const phones = [];
  for (const name of ["everyday phone", "old phone"]) {
    phones.push(
      await device(url, admin, {
        name,
        kind: "android",
        capabilities: {
          hostableSourceTypes: CARRIED,
          multiDeviceModes: Object.fromEntries(CARRIED.map((type) => [type, "partitioned"])),
        },
        types: CARRIED,
      }),
    );
  }

  await readMail(computer.call, []);
  await watchForAReply(admin);
  const due = Date.now() + DEADLINE_MS;
  await readMail(computer.call, [{ externalId: "request", title: iso(due) }]);
  for (const phone of phones) {
    for (const type of CARRIED) {
      const now = iso(Date.now());
      const report = { readStartedAt: now, sentAt: now, normalDelayMs: DAY };
      await phone.call(`/sync-state/${encodeURIComponent(idOf(type))}/frontier`, report);
    }
  }

  const path = `/admin/sync/status/${encodeURIComponent(idOf(MAIL))}`;
  const giveUp = due + 60_000;
  while (!((await admin<Status>(path)).currency?.heldWatches ?? []).some((w) => w.name === WATCH)) {
    if (Date.now() > giveUp) throw new Error("the watch never waited for the mail");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const db = new Database(gateway.dbPath, { timeout: 10_000 });
  try {
    const moveBack = db.prepare(
      `UPDATE source_frontiers
          SET reported_at = reported_at - @by,
              checked_through = checked_through - @by,
              vouched_through = vouched_through - @by
        WHERE device_id = @device`,
    );
    moveBack.run({ device: computer.id, by: 4 * DAY });
    moveBack.run({ device: phones[1]!.id, by: 20 * DAY });
  } finally {
    db.close();
  }
}

if (process.argv[1] === import.meta.filename) {
  const [url, configDir] = process.argv.slice(2);
  if (!url || !configDir) {
    process.stderr.write("usage: source-dates-stage.ts <gateway url> <config dir>\n");
    process.exit(2);
  }
  await stageSourceDates({
    url: new URL(url).origin,
    token: readFileSync(join(configDir, "token"), "utf8").trim(),
    dbPath: join(configDir, "omnesis.db"),
  });
}
