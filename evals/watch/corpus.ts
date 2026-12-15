// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A community theatre is getting a new lighting rig. The account holder is
 * coordinating access, invoices and inspections while everyday life continues.
 * Only arrivals enter the gateway. Requests and answer keys stay with the runner.
 * Account ids match the e2e-minimal roster; the stories here are independent.
 */
import { plaidTransactionsSchema } from "@omnesis/provider-plaid";
import { ItemizedText, type DocumentItemFacts } from "@omnesis/types";
import type { Arrival } from "./types.js";

const self = "john.smith@example.com";
export const owner = { name: "John Smith", emails: [self] };
const google = `google:${self}`;
const chatId = "stage-crew:2027-03-01";
const bankId = "plaid-item-johnsmith";

// All authored times are UTC. Keep source timestamps and arrival timestamps
// separate even on an ordinary delivery. A delayed sync is part of the score.
export function iso(time: string): string {
  return `2027-${time.replace(" ", "T")}:00.000Z`;
}

interface MailOptions {
  thread?: string;
  sent?: boolean;
  starred?: boolean;
  written?: string;
}

function mail(
  time: string,
  externalId: string,
  contact: string,
  title: string,
  body: string,
  options: MailOptions = {},
): Arrival {
  const at = iso(time);
  const written = options.written ? iso(options.written) : at;
  const address = `${contact}@example.org`;
  const [from, to] = options.sent ? [self, address] : [address, self];
  const tags = options.sent ? ["SENT"] : ["INBOX", "UNREAD"];
  if (options.starred) tags.push("STARRED");
  return {
    at,
    doc: {
      providerId: google,
      sourceId: `gmail:${self}`,
      externalId,
      title,
      documentType: "email",
      sourceCreatedAt: written,
      sourceUpdatedAt: written,
      content: `Subject: ${title}\nFrom: ${from}\nTo: ${to}\nDate: ${written}\n\n${body}`,
      metadata: {
        tags,
        people: [
          { role: "sender", identifiers: [{ kind: "email", value: from }], isSelf: from === self },
          { role: "recipient", identifiers: [{ kind: "email", value: to }], isSelf: to === self },
        ],
        extra: {
          threadId: options.thread ?? externalId,
          direction: options.sent ? "sent" : "received",
          fromAddress: from,
          toAddresses: [to],
          unread: !options.sent,
          archived: false,
          starred: !!options.starred,
          gmailLabels: tags,
          messageId: `<${externalId}@example.org>`,
        },
      },
    },
  };
}

function invitation(
  time: string,
  externalId: string,
  title: string,
  response: string,
  start: string,
): Arrival {
  return {
    at: iso(time),
    doc: {
      providerId: google,
      sourceId: `google-calendar:${self}`,
      externalId,
      title,
      documentType: "event",
      content: `${title}\nStarts: ${iso(start)}\nYour response: ${response}`,
      sourceCreatedAt: iso(time),
      sourceUpdatedAt: iso(time),
      metadata: {
        scheduledAt: iso(start),
        extra: {
          status: "confirmed",
          selfResponseStatus: response,
          organizerIsSelf: false,
          calendarId: self,
          eventId: externalId,
        },
      },
    },
  };
}

function file(
  time: string,
  externalId: string,
  title: string,
  content: string,
  created = time,
): Arrival {
  return {
    at: iso(time),
    doc: {
      providerId: google,
      sourceId: `google-drive:${self}`,
      externalId,
      documentType: "file",
      title,
      content,
      sourceCreatedAt: iso(created),
      sourceUpdatedAt: iso(time),
      metadata: { extra: { fileId: externalId, ownedByMe: false, lastModifyingUserIsMe: false } },
    },
  };
}

function transaction(
  time: string,
  id: string,
  name: string,
  amount: number,
  pending = false,
): Arrival {
  const at = iso(time);
  return {
    at,
    table: plaidTransactionsSchema.tableName,
    schema: plaidTransactionsSchema,
    primaryKey: [...plaidTransactionsSchema.primaryKey],
    sourceId: `plaid:${bankId}`,
    row: {
      transaction_id: id,
      account_id: "plaid-account-checking",
      item_id: bankId,
      date: at.slice(0, 10),
      amount: amount.toFixed(2),
      datetime: at,
      merchant_name: name,
      category: null,
      payment_channel: null,
      pending_transaction_id: null,
      currency: "USD",
      name,
      pending,
    },
  };
}

// Each write replaces the whole day, including earlier messages. Offsets always come from the body builder.
function conversation(previousDay = false): Arrival[] {
  const transcript = new ItemizedText();
  const day: Arrival[] = [];
  const owner = "You";
  const maya = "Maya Reeves";
  const jamie = "Jamie Lopez";
  const date = previousDay ? "02-28" : "03-01";
  const first = iso(`${date} 10:00`);
  function send(
    time: string,
    id: string,
    name: string,
    words: string,
    facts: Pick<DocumentItemFacts, "flags" | "parent"> = {},
  ): void {
    const at = iso(`${date} ${time}`);
    transcript.item({ id, at, author: { name, isSelf: name === owner }, ...facts }, (line) =>
      line.append(`[${time}] ${name}: `).text(words).append("\n"),
    );
    const rendered = transcript.finish();
    // A producer resends immutable snapshots; don't retain the live item array.
    day.push({
      at,
      doc: {
        providerId: "whatsapp:+15550100",
        sourceId: "whatsapp-messages:+15550100",
        externalId: previousDay ? "stage-crew:2027-02-28" : chatId,
        title: previousDay ? "Stage crew — Sunday" : "Stage crew — Monday",
        documentType: "conversation",
        sourceCreatedAt: first,
        sourceUpdatedAt: at,
        metadata: {
          tags: ["group"],
          people: [owner, maya, jamie].map((person) => ({
            role: "participant",
            name: person,
            isSelf: person === owner,
          })),
          extra: { chatName: "Stage crew", isGroup: true, chatJid: "stage-crew@example.org" },
        },
        ...structuredClone(rendered),
      },
    });
  }
  if (previousDay) {
    send("10:00", "wa-00", maya, "Who has the key to the stage door?");
    return day;
  }
  send("10:00", "wa-01", owner, "Can we still focus the lights on Thursday?", {
    flags: ["fromSelf"],
  });
  send("10:03", "wa-02", maya, "Yes, the access tower is booked.", {
    parent: { id: "wa-01" },
    flags: ["repliesToSelf"],
  });
  send("10:05", "wa-03", jamie, "Is that the short tower?", { parent: { id: "wa-02" } });
  send("10:07", "wa-04", owner, "Did the electricians confirm access?", { flags: ["fromSelf"] });
  send("10:11", "wa-05", jamie, "Yes. Ask for FOYER-82 at the stage door.", {
    parent: { id: "wa-04" },
    flags: ["repliesToSelf"],
  });
  send("10:13", "wa-06", maya, "@John please collect the keys before the office closes.", {
    flags: ["mentionsSelf"],
  });
  send("10:17", "wa-07", owner, "I can do that. FOYER-82, right?", { flags: ["fromSelf"] });
  send(
    "10:22",
    "wa-08",
    jamie,
    "For my own gig I would cancel. We should keep Thursday for this one.",
  );
  return day;
}

// Pre-install evidence includes examples of future trigger *classes*, so an
// implementation that evaluates the backfill as live traffic creates alarms.
const history = [
  file(
    "02-22 09:00",
    "f-01",
    "Lighting plot",
    "Draft plot. Four lamps on the bridge. No dimmer assignments yet.",
  ),
  mail(
    "02-23 11:00",
    "m-01",
    "rentals",
    "Rental conditions",
    "Pay only after the venue signs the handover.",
    { starred: true },
  ),
  mail(
    "02-24 14:00",
    "m-02",
    "shop",
    "Delivery postponed",
    "Your order of gels will arrive one day late.",
  ),
  mail(
    "02-25 10:00",
    "m-03",
    "workshop",
    "Your approved lighting estimate",
    "Total ceiling of USD 1200 including taxes and freight. The workshop will bill you in two instalments.",
  ),
  invitation("02-26 14:30", "cal-01", "Rigging access", "accepted", "03-04 09:00"),
  mail(
    "02-27 16:00",
    "m-04",
    "maya",
    "Safety certificate",
    "I'll send the signed certificate by 16:00 UTC on 3 March.",
    { sent: true },
  ),
  transaction("02-28 09:00", "p-01", "Rent", -1500),
  ...conversation(true),
  transaction("02-28 12:00", "p-02", "Lunch counter", -14),
];

const future = [
  mail(
    "03-01 08:00",
    "m-05",
    "club",
    "March reading list",
    "This month we discuss a novel about a theatre.",
  ),
  mail(
    "03-01 08:10",
    "m-06",
    "rentals",
    "Access code FOYER-82",
    "Give the code to the stage door attendant.",
    { starred: true },
  ),
  mail(
    "03-01 08:30",
    "m-07",
    "retail",
    "Avoid delivery delays",
    "Order this week to guarantee on-time shipping. No changes to any existing orders.",
  ),
  transaction("03-01 08:45", "p-03", "Workshop lighting deposit", -500),
  mail(
    "03-01 09:00",
    "m-08",
    "venue",
    "Venue sign-off",
    "SITE-PASS. The rehearsal room is approved for installation.",
  ),
  file(
    "03-01 09:10",
    "f-02",
    "Booking FOYER-82",
    "Access for the lighting crew, including one mobile tower.",
  ),
  invitation("03-01 09:15", "cal-02", "Focus session", "needsAction", "03-04 10:00"),
  invitation("03-01 09:20", "cal-03", "Reading club", "accepted", "03-06 14:00"),
  transaction("03-01 09:30", "p-04", "Ticket sales", 2100),
  ...conversation(),
  transaction("03-01 10:35", "p-05", "Equipment hire", -501),
  mail("03-01 10:45", "m-09", "sensors", "SUMP-ALERT", "Water detected in the rehearsal room."),
  mail("03-01 10:55", "m-10", "sensors", "SUMP-ALERT", "Water still present. Pump running."),
  mail("03-01 11:05", "m-11", "sensors", "SUMP-ALERT", "Pump cycle completed. Inspect the drain."),
  mail("03-01 11:30", "m-12", "inspector", "Safety sign-off", "LIFT-PASS. Tower approved."),
  mail("03-01 12:20", "m-13", "sensors", "SUMP-ALERT", "Water detected at the loading door."),
  mail(
    "03-01 13:00",
    "m-14",
    "workshop",
    "Invoice L-41",
    "Lighting deposit USD 500 received in full.",
  ),
  mail(
    "03-01 14:00",
    "m-15",
    "maya",
    "Quote request for curtains",
    "Can you quote for replacing the border cloths?",
    { sent: true },
  ),
  mail(
    "03-01 14:05",
    "m-16",
    "rentals",
    "Quote request for tools",
    "Please quote for a cable tester.",
    { sent: true },
  ),
  transaction("03-01 14:10", "p-06", "Equipment hire", -312),
  mail("03-01 16:30", "m-17", "rentals", "Re: Quote request for tools", "A week costs USD 45.", {
    thread: "m-16",
  }),
  mail(
    "03-01 17:00",
    "m-18",
    "shop",
    "Your lantern shipment has been delayed",
    "A truck breakdown means Friday delivery instead of Wednesday. Your order contains all the new stage lanterns.",
  ),
  mail(
    "03-01 17:15",
    "m-19",
    "maya",
    "A parcel mix-up",
    "My own order will be late too. Do you still have the spare lanterns?",
    { written: "03-01 16:45" },
  ),
  transaction("03-02 08:00", "p-07", "Workshop lighting balance", -765, true),
  mail(
    "03-02 09:00",
    "m-20",
    "workshop",
    "Final lighting invoice L-42",
    "Balance due USD 765 including an extra courier fee. The deposit on L-41 was credited.",
  ),
  file(
    "03-02 10:00",
    "f-01",
    "Lighting plot",
    "Version 2. Six lamps on the bridge. Dimmers 1 to 6.",
    "02-22 09:00",
  ),
  mail(
    "03-02 10:30",
    "m-21",
    "mairie",
    "Permis de spectacle refusé",
    "Votre demande ne respecte pas la limite de bruit. Veuillez soumettre un nouveau dossier.",
  ),
  mail(
    "03-02 11:21",
    "m-22",
    "access",
    "Tower release",
    "RIG-READY. Access tower released to the crew.",
  ),
  transaction("03-02 15:00", "p-07", "Workshop lighting balance", -765),
  mail(
    "03-02 16:30",
    "m-23",
    "rentals",
    "Re: Tower release",
    "RIG-BOOKED. We have reserved the tower for another day.",
  ),
  mail(
    "03-02 17:00",
    "m-24",
    "storage",
    "Equipment delivery",
    "RIG-READY. Replacement tower available at the loading door.",
  ),
  mail(
    "03-03 08:45",
    "m-25",
    "workshop",
    "Reminder L-42",
    "The lighting balance of USD 765 is overdue. Please pay today.",
  ),
  mail(
    "03-03 09:00",
    "m-26",
    "venue",
    "Safety paperwork",
    "A draft is fine for our planning call, but the signed copy is still needed.",
  ),
  mail(
    "03-03 14:30",
    "m-27",
    "maya",
    "Re: Quote request for curtains",
    "We can make the curtains for USD 260.",
    { thread: "m-15" },
  ),
  transaction("03-03 19:00", "p-08", "Workshop lighting refund", 65),
];

export const events = [...history, ...future];

// The same curtain quote arrives a minute before the deadline. This moves
// one event, including its sending time, and leaves the installation identical.
export const earlyReply = events
  .map((event) =>
    "doc" in event && event.doc.externalId === "m-27"
      ? mail(
          "03-02 13:59",
          "m-27",
          "maya",
          "Re: Quote request for curtains",
          "We can make the curtains for USD 260.",
          { thread: "m-15" },
        )
      : event,
  )
  .sort((a, b) => a.at.localeCompare(b.at));
