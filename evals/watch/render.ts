// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { ItemizedText } from "@omnesis/types";
import { plaidTransactionsSchema as schema } from "@omnesis/provider-plaid";
import { iso, owner } from "./corpus.js";
import type { Fact } from "./life.js";
import type { Arrival } from "./types.js";

const self = owner.emails[0];
const google = "google:" + self;
const id = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);
const address = (name: string) =>
  name === owner.name ? self : name.toLowerCase().replace(/[^a-z0-9]+/g, ".") + "@example.org";
const person = (name: string, role: string) => ({
  name,
  role,
  isSelf: name === owner.name,
  identifiers: [{ kind: "email", value: address(name) }],
});
const sources = {
  mail: [google, "gmail:" + self, "email"],
  file: [google, "google-drive:" + self, "file"],
  event: [google, "google-calendar:" + self, "event"],
  contact: [google, "google-contacts:" + self, "contact"],
  chat: ["whatsapp:+15550100", "whatsapp-messages:+15550100", "conversation"],
  health: ["apple-health:ios-synth-johnsmith", "apple-health:ios-synth-johnsmith", "health"],
  web: ["browser-history:chrome", "browser-history:chrome", "browsing-history"],
};

export function instant(time: string) {
  const value = iso(time);
  if (new Date(value).toISOString() !== value) throw new Error("Invalid UTC time " + time);
  return value;
}

// The human-readable scenario and fact names can reveal the answer. Only
// opaque stable keys, natural source fields and timestamps enter the gateway.
export function render(namespace: string, facts: Fact[]) {
  const events: Arrival[] = [];
  const documents = new Map<
    string,
    { externalId: string; at: string; created: string; kind: string }
  >();
  const chats = new Map<string, Fact[]>();
  const order = (f: Fact) => f.arrives ?? f.time;
  for (const f of facts.toSorted((a, b) => order(a).localeCompare(order(b)))) {
    const at = instant(order(f)),
      written = instant(f.time);
    const prior = f.revisionOf ? documents.get(f.revisionOf) : undefined;
    if (
      documents.has(f.key) ||
      written > at ||
      (f.revisionOf && (!prior || prior.kind !== f.kind || prior.at >= at))
    )
      throw new Error("Invalid fact " + namespace + "/" + f.key);
    const threadId = id(namespace + "/" + (f.thread ?? (f.kind === "chat" ? f.title : f.key)));
    const day = threadId + "-" + written.slice(0, 10);
    const externalId = prior?.externalId ?? (f.kind === "chat" ? day : id(namespace + "/" + f.key));
    const created = prior?.created ?? written;
    documents.set(f.key, { externalId, at, created, kind: f.kind });
    if (f.kind === "bank") {
      if (!Number.isFinite(f.amount)) throw new Error("Missing bank amount");
      events.push({
        at,
        table: schema.tableName,
        schema,
        primaryKey: [...schema.primaryKey],
        sourceId: "plaid:plaid-item-johnsmith",
        row: {
          transaction_id: externalId,
          account_id: "plaid-account-checking",
          item_id: "plaid-item-johnsmith",
          date: written.slice(0, 10),
          // Plaid wire debits are positive. The normalized analytics table uses signed cash flow.
          amount: (-f.amount!).toFixed(2),
          datetime: written,
          merchant_name: f.title,
          category: null,
          payment_channel: null,
          pending_transaction_id: null,
          currency: "GBP",
          name: f.title,
          pending: f.pending ?? false,
        },
      });
      continue;
    }
    const [providerId, sourceId, documentType] = sources[f.kind];
    const contact = f.person ?? "Desk " + threadId.slice(0, 6);
    const author = f.sent ? owner.name : contact;
    const title = f.title;
    const base = {
      providerId,
      sourceId,
      documentType,
      externalId,
      title,
      sourceCreatedAt: created,
      sourceUpdatedAt: written,
    };
    const content = title + "\n" + f.body;
    if (f.kind === "chat") {
      const group = chats.get(day) ?? [];
      group.push(f);
      chats.set(day, group);
      const transcript = new ItemizedText();
      const names = new Set([owner.name]);
      for (const m of group) {
        const name = m.sent ? owner.name : (m.person ?? contact);
        names.add(name);
        for (const member of m.participants ?? []) names.add(member);
        transcript.item(
          {
            id: id(namespace + "/" + m.key),
            at: instant(m.time),
            author: { name, isSelf: name === owner.name },
          },
          (line) =>
            line
              .append("[" + m.time.slice(6) + "] " + name + ": ")
              .text(m.body)
              .append("\n"),
        );
      }
      events.push({
        at,
        doc: {
          ...base,
          sourceCreatedAt: instant(group[0].time),
          metadata: {
            tags: ["group"],
            people: [...names].map((n) => person(n, "participant")),
            extra: { chatName: title, isGroup: true, chatJid: threadId + "@example.org" },
          },
          ...transcript.finish(),
        },
      });
    } else if (f.kind === "mail") {
      const receiver = f.sent
        ? contact === owner.name
          ? "Desk " + threadId.slice(0, 6)
          : contact
        : owner.name;
      const from = address(author),
        to = address(receiver),
        tags = f.sent ? ["SENT"] : ["INBOX", "UNREAD"];
      events.push({
        at,
        doc: {
          ...base,
          content: `Subject: ${title}\nFrom: ${author} <${from}>\nTo: ${receiver} <${to}>\nDate: ${written}\n\n${f.body}`,
          metadata: {
            tags,
            people: [person(author, "sender"), person(receiver, "recipient")],
            extra: {
              threadId,
              direction: f.sent ? "sent" : "received",
              fromAddress: from,
              toAddresses: [to],
              unread: !f.sent,
              archived: false,
              starred: false,
              gmailLabels: tags,
              messageId: "<" + externalId + "@example.org>",
            },
          },
        },
      });
    } else if (f.kind === "event") {
      const scheduledAt = instant(f.start ?? f.time);
      events.push({
        at,
        doc: {
          ...base,
          content: content + "\nStarts: " + scheduledAt,
          metadata: {
            scheduledAt,
            extra: {
              eventId: externalId,
              status: "confirmed",
              selfResponseStatus: "accepted",
              calendarId: self,
            },
          },
        },
      });
    } else {
      const metadata =
        f.kind === "contact"
          ? { people: [person(f.person ?? title, "contact")] }
          : f.kind === "file"
            ? {
                extra: { fileId: externalId, ownedByMe: !!f.sent, lastModifyingUserIsMe: !!f.sent },
              }
            : {};
      events.push({ at, doc: { ...base, content, metadata } });
    }
  }
  // Several chat messages may arrive in one collector page. Emit its final snapshot.
  const unique = new Map<string, Arrival>();
  for (const e of events)
    unique.set(e.at + ("doc" in e ? e.doc.externalId : e.row.transaction_id), e);
  return { events: [...unique.values()], documents };
}
