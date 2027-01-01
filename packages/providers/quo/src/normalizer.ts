// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { computeContentHash, countryNameToISO2, normalizePhone } from "@omnesis/core";
import { renderTextParts } from "@omnesis/types";
import type { DocumentInput, PersonMention, ProviderId, SourceId } from "@omnesis/types";
import type { QuoMessage } from "./schemas.js";

/**
 * Longest message text one document carries; Quo sends at most 1,600
 * characters. A longer text continues in further documents.
 */
export const MAX_TEXT_CHARS = 20_000;

/** The title of one part of something that took `parts` documents. */
export function partTitle(title: string, part: number, parts: number): string {
  return part === 1 ? title : `${title} (part ${part} of ${parts})`;
}

/** What a later part's body opens with, so a part found on its own says what it is. */
export function partHeading(part: number, parts: number): string {
  return part === 1 ? "" : `_(part ${part} of ${parts})_\n\n`;
}

/** One of the organization's own Quo numbers. */
export interface QuoLine {
  id: string;
  /** E.164. */
  number: string;
  name?: string;
}

export interface NormalizeContext {
  providerId: ProviderId;
  sourceId: SourceId;
  /** The organization id (`OR…`), which is the account id. */
  organizationId: string;
  /** The organization's numbers by Quo phone-number id. */
  lines: ReadonlyMap<string, QuoLine>;
  /** ISO 3166-1 region used when a number is not already international. */
  phoneRegion?: string;
  /** Names from the workspace's Quo contacts, by E.164 number. */
  names?: ReadonlyMap<string, string>;
}

/** The self LID: the account's own organization, paired through `selfIdentity`. */
export function quoLid(organizationId: string): string {
  return `quo:${organizationId}`;
}

/**
 * Where a message opens in Quo's web app: its conversation in the number's
 * inbox, scrolled to the message. The shape is the one Quo itself puts in a
 * webhook's `links.quo`; a message with no number has no inbox to open in.
 */
export function quoMessageUrl(message: QuoMessage): string | undefined {
  if (!message.phoneNumberId) return undefined;
  return (
    `https://my.quo.com/inbox/${encodeURIComponent(message.phoneNumberId)}` +
    `/c/${encodeURIComponent(message.conversationId)}?at=${encodeURIComponent(message.id)}`
  );
}

/** `urlPatterns` entry: group 1 is the message id, which is the external id. */
export const QUO_MESSAGE_URL_PATTERN =
  "my\\.quo\\.com/inbox/PN[A-Za-z0-9]+/c/CN[A-Za-z0-9]+\\?(?:[^#\\s]*&)?at=(AC[A-Za-z0-9]+)";

const E164 = /^\+[1-9]\d{6,14}$/;
const SHORT_CODE = /^\d{3,8}$/;
const WITHHELD = /^(anonymous|blocked|restricted)$/i;

/** What a `from` or `to` value is: a dialable number, or something that names nobody. */
export type Party =
  | { kind: "phone"; value: string }
  | { kind: "short-code"; value: string }
  | { kind: "withheld"; value: string }
  | { kind: "sender-id"; value: string };

export function classify(raw: string, region?: string): Party {
  const value = raw.trim();
  if (E164.test(value)) {
    // Quo already writes numbers in E.164. A number the phone library does
    // not recognise yet (a newly opened range, a reserved test range) is
    // still the canonical form, so it is kept rather than losing the person.
    return { kind: "phone", value: normalizePhone(value, countryNameToISO2(region)) ?? value };
  }
  if (SHORT_CODE.test(value)) return { kind: "short-code", value };
  if (WITHHELD.test(value)) return { kind: "withheld", value };
  return { kind: "sender-id", value };
}

/** A number with the contact name Quo knows it by, the way Quo's inbox shows it. */
export function formatNumber(phone: string, name: string | undefined): string {
  return name ? `${phone} (${name})` : phone;
}

/**
 * One Quo text message as one document.
 *
 * An outgoing message was sent from one of the organization's own numbers,
 * which is the account owner's side of the conversation; its sender is the
 * self LID (`quo:<organization>`), which the gateway resolves to the self
 * person through the descriptor's `selfIdentity`, together with the Quo
 * number it went out on. An incoming message names that same self as a
 * recipient. Everyone else is a phone number; short codes, alphanumeric
 * sender ids and withheld callers name nobody and become no person.
 *
 * A number the workspace's contacts name shows that name beside it in the
 * title and the From and To lines, and the name goes on its person.
 *
 * `recordings` are the words of the recordings sent with it, a line each.
 */
export function normalizeMessage(
  message: QuoMessage,
  ctx: NormalizeContext,
  recordings: readonly string[] = [],
): DocumentInput[] {
  const outgoing = message.direction === "outgoing";
  const ownNumbers = new Set(
    [...ctx.lines.values()].map((l) => canonicalPhone(l.number, ctx.phoneRegion) ?? l.number),
  );
  const line = ctx.lines.get(message.phoneNumberId ?? "");
  const lineNumber =
    (line ? (canonicalPhone(line.number, ctx.phoneRegion) ?? line.number) : undefined) ??
    (outgoing
      ? canonicalPhone(message.from, ctx.phoneRegion)
      : message.to
          .map((t) => canonicalPhone(t, ctx.phoneRegion))
          .find((n) => n && ownNumbers.has(n)));
  if (lineNumber) ownNumbers.add(lineNumber);

  const sender = classify(message.from, ctx.phoneRegion);
  const recipients = message.to.map((t) => classify(t, ctx.phoneRegion));
  const isOwn = (p: Party) => p.kind === "phone" && ownNumbers.has(p.value);
  const counterparts = dedupe(
    [...(outgoing ? [] : [sender]), ...recipients].filter((p) => !isOwn(p)),
  );

  const self: PersonMention = {
    role: outgoing ? "sender" : "recipient",
    identifiers: [
      { kind: "lid", value: quoLid(ctx.organizationId) },
      ...(lineNumber ? [{ kind: "phone" as const, value: lineNumber }] : []),
    ],
  };
  const people: PersonMention[] = [self];
  for (const party of counterparts) {
    if (party.kind !== "phone") continue;
    const role = !outgoing && party.value === sender.value ? "sender" : "recipient";
    const name = ctx.names?.get(party.value);
    people.push({
      role,
      ...(name ? { name } : {}),
      identifiers: [{ kind: "phone", value: party.value }],
    });
  }

  const label = (p: Party) =>
    p.kind === "phone" ? formatNumber(p.value, ctx.names?.get(p.value)) : p.value;
  const isGroup = counterparts.length > 1;
  const names = counterparts.map((p) => p.value);
  const title = outgoing
    ? `${isGroup ? "Group text" : "Text"} to ${listLabel(counterparts.map(label))}`
    : `${isGroup ? "Group text" : "Text"} from ${sender.kind === "withheld" ? "a withheld number" : label(sender)}`;

  const lineLabel = lineNumber ? `${lineNumber}${line?.name ? ` (${line.name})` : ""}` : undefined;
  const media = message.media ?? [];
  const mediaLine = media.length
    ? `_${media.length} attachment${media.length === 1 ? "" : "s"}${
        media.some((m) => m.type)
          ? ` (${[...new Set(media.map((m) => m.type ?? "unknown type"))].join(", ")})`
          : ""
      }_`
    : undefined;
  const facts = [
    "",
    "---",
    outgoing
      ? `Outgoing text, sent from the Quo number ${lineLabel ?? message.from}`
      : `Incoming text, received on the Quo number ${lineLabel ?? "of this workspace"}`,
    `From: ${isOwn(sender) ? message.from : label(sender)}`,
    `To: ${recipients.map((r, i) => (isOwn(r) ? message.to[i] : label(r))).join(", ")}`,
  ];
  const said = [...(message.text.trim() ? [message.text] : []), ...recordings];
  const rendered = renderTextParts({
    externalId: message.id,
    maxChars: MAX_TEXT_CHARS,
    body: said.length > 0 ? said.join("\n\n") : "_(no text)_",
    header: partHeading,
    // Every part says whose message it is; the attachments are said once.
    footer: (part) => ["", ...(part === 1 && mediaLine ? [mediaLine] : []), ...facts].join("\n"),
  });

  const automated = !outgoing && (sender.kind === "short-code" || sender.kind === "sender-id");
  const sourceUrl = quoMessageUrl(message);
  const createdAt = new Date(message.createdAt).toISOString();
  const updatedAt = message.updatedAt ? new Date(message.updatedAt).toISOString() : createdAt;

  return rendered.map(({ externalId, content, continuation, part, parts }) => ({
    providerId: ctx.providerId,
    sourceId: ctx.sourceId,
    externalId,
    title: partTitle(title, part, parts),
    content,
    contentHash: computeContentHash(content),
    ...(continuation ? { continuation } : {}),
    metadata: {
      documentType: "conversation",
      ...(sourceUrl ? { sourceUrl } : {}),
      people,
      ...(automated ? { automatedSender: true } : {}),
      extra: {
        direction: message.direction,
        threadId: message.conversationId,
        fromSelf: outgoing,
        ...(message.phoneNumberId ? { quoNumberId: message.phoneNumberId } : {}),
        isGroup,
        deliveryStatus: message.status,
        counterparts: names,
        ...(lineNumber ? { quoNumber: lineNumber } : {}),
        ...(line?.name ? { quoNumberName: line.name } : {}),
      },
    },
    sourceCreatedAt: createdAt,
    sourceUpdatedAt: updatedAt < createdAt ? createdAt : updatedAt,
  }));
}

/** The E.164 form of a dialable number, or nothing for a short code, sender id or withheld caller. */
export function canonicalPhone(raw: string, region?: string): string | undefined {
  const party = classify(raw, region);
  return party.kind === "phone" ? party.value : undefined;
}

function dedupe(parties: Party[]): Party[] {
  const seen = new Set<string>();
  return parties.filter((p) => {
    const key = `${p.kind}:${p.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The first few values, and how many more there are. */
export function listLabel(values: string[]): string {
  if (values.length === 0) return "nobody";
  if (values.length <= 3) return values.join(", ");
  return `${values.slice(0, 3).join(", ")} and ${values.length - 3} more`;
}
