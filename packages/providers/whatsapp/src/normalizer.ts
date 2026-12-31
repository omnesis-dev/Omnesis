// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  boundedSelfAuthoredText,
  DOCUMENT_ITEM_LIMITS,
  documentItemsProblem,
  ProviderId,
  renderItemizedParts,
  SourceId,
} from "@omnesis/types";

import {
  computeContentHash,
  describeChatPicture,
  resolveEffectiveMimeType,
  createLogger,
  normalizePhone,
  extractEmailsFromText,
  extractPhonesFromText,
  parseSourceKey,
  formatLid,
  WHATSAPP_LID_PLATFORM,
  transcriptionPlaceholderNote,
  AUDIO_UNREADABLE,
} from "@omnesis/core";
import {
  bestContactName,
  buildContactIndex,
  contactsForJid,
  usableName,
  type ContactIndex,
} from "./contact-identity.js";
import type {
  DocumentInput,
  ProviderId as ProviderIdType,
  SourceId as SourceIdType,
  PersonMention,
  PersonIdentifier,
  DocumentItemFacts,
  DocumentItemFlag,
  ItemizedBlock,
  ItemWriter,
} from "@omnesis/types";
import type { StoredMessage, StoredChat, StoredContact } from "./types.js";

const log = createLogger("source:whatsapp-messages").child("normalizer");

/**
 * The most characters one document of a day holds. A day past it, or with
 * more messages than one document may declare, continues in further
 * documents; no message is cut or left out.
 */
export const MAX_DAY_PART_CHARS = 2_000_000;

/** Source-native identities shared by document people and transcription context. */
export function whatsappPersonIdentifiers(
  senderJid: string,
  sourceId: SourceIdType,
  lidPhoneMap: Map<string, string>,
  contactIndex: ContactIndex,
  fromMe = false,
): PersonIdentifier[] {
  let phoneValue: string | undefined;
  let lidValue: string | undefined;

  if (senderJid.endsWith("@s.whatsapp.net")) {
    const jidPhone = senderJid.split("@")[0];
    phoneValue = normalizePhone("+" + jidPhone) ?? undefined;
  } else if (senderJid.endsWith("@lid")) {
    lidValue = senderJid.split("@")[0];
    phoneValue = lidPhoneMap.get(lidValue);
    // Fall back to the contact's phoneNumber field (Baileys populates
    // this on `contacts.upsert` for known LID-mapped contacts) when
    // the lid_pn_match-driven map hasn't seen this LID yet. This also
    // lets the gateway people resolver merge LID-only mentions with
    // phone-based people from other sources (iMessage etc).
    if (!phoneValue) {
      const viaLid = contactIndex.byLidJid.get(senderJid);
      const phoneJid = viaLid?.jid;
      if (phoneJid?.endsWith("@s.whatsapp.net")) {
        phoneValue = normalizePhone("+" + phoneJid.split("@")[0]) ?? undefined;
      }
    }
  }

  // For self, fall back to account phone from sourceId
  if (fromMe && !phoneValue) {
    const { accountId } = parseSourceKey(String(sourceId));
    if (accountId) phoneValue = normalizePhone(accountId) ?? undefined;
  }

  const identifiers: PersonIdentifier[] = [];
  if (phoneValue) identifiers.push({ kind: "phone", value: phoneValue });
  if (lidValue)
    identifiers.push({ kind: "lid", value: formatLid(WHATSAPP_LID_PLATFORM, lidValue) });
  return identifiers;
}

/**
 * Resolve a display name for a JID.
 * Prefers: a stored contact's name > the message's push name > the 1:1
 * chat's name > JID-aware fallback.
 *
 * The contact lookup crosses the phone/LID divide through `contactIndex`, so
 * a name stored under a person's phone JID labels their LID messages and the
 * other way round. Every name passes `usableName`: a raw JID or a masked
 * phone number such as `+1∙∙∙∙∙∙∙∙42` is never used as a name.
 *
 * JID-aware fallback distinguishes between real phone JIDs
 * (`<digits>@s.whatsapp.net`) and opaque participant LIDs
 * (`<digits>@lid`). LIDs are NOT phone numbers — rendering them as
 * `+<digits>` fabricates a fake phone-shaped string that downstream
 * alias-typing then writes into `person_aliases` as
 * `alias_type='name'`, polluting people-resolution. The lid → real-phone
 * map provided by the source layer (built from Baileys `lid_pn_match`
 * events) is the right resolution path; when it has no entry, fall back
 * to a stable `LID …` label that's clearly not a phone.
 */
export function resolveDisplayName(
  jid: string,
  fromMe: boolean,
  senderName: string,
  contacts: Map<string, StoredContact>,
  chat?: StoredChat,
  lidPhoneMap?: Map<string, string>,
  contactIndex?: ContactIndex,
): string {
  if (fromMe) return "You";

  // The user's saved address-book name wins, then the contact's self-set
  // pushName, then the business/verified display name (the only real label a
  // business contact with no saved name carries).
  const index = contactIndex ?? buildContactIndex(contacts, lidPhoneMap);
  const contactName = bestContactName(contactsForJid(jid, contacts, index));
  if (contactName) return contactName;

  const pushName = usableName(senderName);
  if (pushName) return pushName;

  const chatName = chat && !chat.isGroup ? usableName(chat.name) : undefined;
  if (chatName) return chatName;

  // JID-aware fallback. Phone JIDs render as `+<digits>` (the digits ARE
  // a real phone). LID JIDs are opaque participant identifiers — render
  // through the lid → phone map when available, otherwise as a stable
  // non-phone-shaped `LID …` label so the gateway doesn't mistype it.
  if (jid.endsWith("@lid")) {
    const lid = jid.split("@")[0];
    const phone = lidPhoneMap?.get(lid);
    if (phone) return phone;
    return lid ? `LID ${lid.slice(0, 8)}…` : jid;
  }
  if (jid.endsWith("@s.whatsapp.net")) {
    const phone = jid.split("@")[0];
    return phone ? `+${phone}` : jid;
  }
  // Unknown JID shape — return the raw JID rather than fabricate a
  // pseudo-phone, so it doesn't leak into people-resolution.
  return jid;
}

/**
 * Build the document's `sourceUrl` for a WhatsApp conversation.
 *
 * Only 1:1 chats keyed by a real phone JID (`<digits>@s.whatsapp.net`)
 * get a deep link, via the documented `whatsapp://send?phone=<E.164>`
 * scheme. Groups (`@g.us`), LID-only chats (`@lid`), and broadcasts
 * have no public deep-link form — `whatsapp://chat?jid=…` is not part
 * of WhatsApp's URL scheme and the desktop app silently ignores the
 * `jid` query, opening whatever chat it happened to have focused. We
 * return `undefined` in those cases so the UI hides the "open in
 * source" affordance (or falls back to the in-app document viewer in
 * agent surfaces) instead of producing a misleading link.
 */
export function whatsappSourceUrl(chatJid: string): string | undefined {
  if (!chatJid.endsWith("@s.whatsapp.net")) return undefined;
  const phone = chatJid.slice(0, -"@s.whatsapp.net".length);
  if (!/^\d+$/.test(phone)) return undefined;
  return `whatsapp://send?phone=${phone}`;
}

/**
 * Resolve a fallback display name for a *group* chat when WhatsApp
 * never gave us a real `chat.name` (Baileys stores the JID itself as
 * `name` for groups whose metadata never arrived). Derives a name from
 * the group's participants — top 3 distinct non-self display names plus
 * a `+N` overflow count — so the title reads
 * `Hugo, Eve, Nora +2 (group) — 2026-04-25` instead of
 * `33639980456-1604073028@g.us (group) — 2026-04-25`.
 *
 * Returns chat.name unchanged when it's already a real (non-JID) name.
 */
function resolveGroupFallbackName(
  chatJid: string,
  messages: StoredMessage[],
  chat: StoredChat | undefined,
  contacts: Map<string, StoredContact>,
  lidPhoneMap: Map<string, string>,
  contactIndex: ContactIndex,
  isSelfJid: (jid: string) => boolean,
): string {
  const chatName = usableName(chat?.name);
  if (chatName) return chatName;

  // Pick one display name per participant JID. Process messages first
  // (their senderName usually beats the JID-aware fallback we'd get
  // from a roster member with no contact info), then fill in roster
  // members who didn't speak today.
  const byJid = new Map<string, string>();
  const remember = (jid: string, name: string): void => {
    if (!name || name === "You") return;
    if (byJid.has(jid)) return;
    byJid.set(jid, name);
  };
  for (const msg of messages) {
    if (msg.type === "system" || msg.fromMe || isSelfJid(msg.senderJid)) continue;
    remember(
      msg.senderJid,
      resolveDisplayName(
        msg.senderJid,
        false,
        msg.senderName,
        contacts,
        chat,
        lidPhoneMap,
        contactIndex,
      ),
    );
  }
  if (chat?.participants) {
    for (const memberJid of chat.participants) {
      if (isSelfJid(memberJid)) continue;
      remember(
        memberJid,
        resolveDisplayName(memberJid, false, "", contacts, chat, lidPhoneMap, contactIndex),
      );
    }
  }

  // De-dupe by display name (different JIDs occasionally resolve to the
  // same name, e.g. multi-device) and sort alphabetically so the title
  // is stable across days as long as the group membership is — without
  // this, the same group renders dozens of distinct titles depending on
  // who happened to speak that day, which fragments search and inflates
  // index churn.
  const distinct = Array.from(new Set(byJid.values())).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );

  if (distinct.length === 0) return chatJid.split("@")[0];
  const top = distinct.slice(0, 3);
  const rest = distinct.length - top.length;
  return rest > 0 ? `${top.join(", ")} +${rest}` : top.join(", ");
}

/**
 * Resolve the best display name for the *other party* in a 1:1 chat.
 * Used for both the document title and the structured PersonMention so
 * the gateway people resolver can match the same person across documents
 * via their LID even when only the group chat carries their human name.
 *
 * Priority: any stored contact for the person, whether it is filed under
 * the chat's phone JID or its LID → chat.name → first non-self message's
 * senderName → JID-aware fallback. Chat names are user-set via WhatsApp's
 * "Edit name" and are more authoritative than the sender's self-reported
 * pushName. A raw JID (Baileys' default for chats never given a name) or a
 * masked phone number (what WhatsApp sends for people whose number it keeps
 * private) is skipped at every step.
 */
function resolveOneToOnePartyName(
  chatJid: string,
  messages: StoredMessage[],
  chat: StoredChat | undefined,
  contacts: Map<string, StoredContact>,
  lidPhoneMap: Map<string, string>,
  contactIndex: ContactIndex,
): string {
  const contactName = bestContactName(contactsForJid(chatJid, contacts, contactIndex));
  if (contactName) return contactName;
  const chatName = usableName(chat?.name);
  if (chatName) return chatName;
  for (const msg of messages) {
    if (msg.fromMe || msg.type === "system") continue;
    const pushName = usableName(msg.senderName);
    if (pushName) return pushName;
  }
  return resolveDisplayName(chatJid, false, "", contacts, undefined, lidPhoneMap, contactIndex);
}

/** The account holder's own phone and the JIDs WhatsApp names them by. */
export function whatsappSelfIdentity(
  sourceId: SourceIdType,
  lidPhoneMap: Map<string, string>,
): {
  phone: string | undefined;
  bareJid: string | undefined;
  lidJids: Set<string>;
  isSelfJid: (jid: string) => boolean;
} {
  const accountId = parseSourceKey(String(sourceId)).accountId;
  const phone = accountId ? (normalizePhone(accountId) ?? undefined) : undefined;
  const bareJid = phone ? `${phone.replace(/^\+/, "")}@s.whatsapp.net` : undefined;
  const lidJids = new Set<string>();
  if (phone) {
    for (const [lid, mapped] of lidPhoneMap) {
      if (mapped === phone) lidJids.add(`${lid}@lid`);
    }
  }
  return { phone, bareJid, lidJids, isSelfJid: (jid) => jid === bareJid || lidJids.has(jid) };
}

/**
 * The name a chat is known by when no day of it is at hand: the group subject
 * or, for a group WhatsApp never named, its first members; for a one-to-one
 * chat, the other party's saved name, then the name they chose, then their
 * number. The same resolution a day document's title uses, without the day's
 * messages.
 */
export function whatsappChatLabel(
  chat: StoredChat,
  contacts: Map<string, StoredContact>,
  lidPhoneMap: Map<string, string>,
  contactIndex: ContactIndex,
  isSelfJid: (jid: string) => boolean,
): string {
  const jid = chat.jid;
  if (jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid")) {
    return resolveOneToOnePartyName(jid, [], chat, contacts, lidPhoneMap, contactIndex);
  }
  return resolveGroupFallbackName(jid, [], chat, contacts, lidPhoneMap, contactIndex, isSelfJid);
}

/**
 * The line that stands for a picture, video or PDF without text, named as the day document
 * that carries it names its chat and its senders.
 */
export function describeWhatsAppPicture(
  msg: StoredMessage,
  day: { title: string; date: string },
  chat: StoredChat | undefined,
  contacts: Map<string, StoredContact>,
  lidPhoneMap: Map<string, string>,
  contactIndex: ContactIndex,
): string {
  const suffix = ` — ${day.date}`;
  return describeChatPicture({
    mimeType: resolveEffectiveMimeType(msg.media?.filename ?? "", msg.media?.mimetype ?? ""),
    chat: day.title.endsWith(suffix) ? day.title.slice(0, -suffix.length) : day.title,
    isGroup: chat?.isGroup === true,
    ...(msg.fromMe
      ? {}
      : {
          sender: resolveDisplayName(
            msg.senderJid,
            false,
            msg.senderName,
            contacts,
            chat,
            lidPhoneMap,
            contactIndex,
          ),
        }),
    date: day.date,
    time: formatTime(msg.timestamp),
  });
}

/**
 * Format a timestamp as HH:MM for display in chat content.
 * See #406 — planned: write clock times with a zone.
 */
function formatTime(timestamp: number): string {
  const d = new Date(timestamp * 1000);
  return d.toTimeString().slice(0, 5); // HH:MM
}

/**
 * Write one message's markdown through `w`: the quote preview, time, sender
 * and media placeholder with `append`, the sender's own words with `text`.
 * A caption, a voice note's transcript and a text message's body are words;
 * a file name, a place label, a shared contact's name and a system line are
 * not.
 */
function writeMessage(
  w: ItemWriter,
  msg: StoredMessage,
  sender: string,
  contacts: Map<string, StoredContact>,
  chat?: StoredChat,
  contactIndex?: ContactIndex,
): void {
  const time = formatTime(msg.timestamp);

  // Handle quoted/reply messages
  let quoteLine = "";
  if (msg.quotedText) {
    const quoteSender = msg.quotedSender
      ? resolveDisplayName(msg.quotedSender, false, "", contacts, chat, undefined, contactIndex)
      : "someone";
    quoteLine = `> _${quoteSender}: ${msg.quotedText.split("\n")[0]}_\n`;
  }
  const head = `**${time}** ${sender}: `;
  const words = (text: string): void => {
    if (text) w.text(text);
  };
  const caption = (text: string): void => {
    if (!text) return;
    w.append(" ");
    w.text(text);
  };

  switch (msg.type) {
    case "text":
      w.append(`${quoteLine}${head}`);
      words(msg.text);
      return;

    case "image": {
      const filename = msg.media?.filename ?? "photo";
      w.append(`${quoteLine}${head}[Image: ${filename}]`);
      caption(msg.text);
      return;
    }

    case "video": {
      const duration = msg.media?.seconds
        ? ` ${Math.floor(msg.media.seconds / 60)}:${String(msg.media.seconds % 60).padStart(2, "0")}`
        : "";
      w.append(`${quoteLine}${head}[Video${duration}]`);
      caption(msg.text);
      return;
    }

    case "audio": {
      const duration = msg.media?.seconds
        ? `${Math.floor(msg.media.seconds / 60)}:${String(msg.media.seconds % 60).padStart(2, "0")}`
        : "?";
      const label = msg.media?.isVoiceNote ? "Voice note" : "Audio";
      // A transcribed voice note renders its spoken text after the placeholder,
      // so it becomes part of the indexed/searchable conversation content.
      const transcript = msg.transcript?.trim();
      if (transcript) {
        w.append(`${quoteLine}${head}[${label}, ${duration}]: `);
        w.transcript(transcript);
        return;
      }
      // Otherwise the placeholder says why there is no spoken text: audio gone
      // from the CDN/phone, or that could not be decoded, is a fact the store
      // knows; everything else (queued, no transcriber, no speech) the
      // source's transcription pass worked out for this render. A bare
      // placeholder means the source has no transcriber wired at all.
      const state =
        msg.mediaState === "unavailable"
          ? msg.mediaLastError === AUDIO_UNREADABLE
            ? "audio-unreadable"
            : "audio-unavailable"
          : msg.transcription;
      const suffix = state ? ` — ${transcriptionPlaceholderNote(state)}` : "";
      w.append(`${quoteLine}${head}[${label}, ${duration}${suffix}]`);
      return;
    }

    case "document": {
      const filename = msg.media?.filename ?? "file";
      w.append(`${quoteLine}${head}[Document: ${filename}]`);
      return;
    }

    case "sticker":
      w.append(`${head}[Sticker]`);
      return;

    case "media":
      // A media message whose specific kind we can't determine (a newer media
      // type, or media whose file is no longer downloaded — e.g. expired or
      // view-once). Render a generic placeholder plus any caption.
      w.append(`${quoteLine}${head}[Media]`);
      caption(msg.text);
      return;

    case "location":
      w.append(`${quoteLine}${head}[Location] ${msg.text}`);
      return;

    case "contact":
      w.append(`${quoteLine}${head}[Contact] ${msg.text}`);
      return;

    case "reaction":
      w.append(`${head}${msg.reactionEmoji} _(reaction)_`);
      return;

    case "system":
      w.append(`**${time}** _${msg.text}_`);
      return;

    default:
      if (msg.text) {
        w.append(`${quoteLine}${head}`);
        w.text(msg.text);
      } else {
        w.append(`${head}[${msg.type}]`);
      }
  }
}

/** A JID without its device suffix (the `:3` between the user and the `@`), which names the account, not one device. */
function bareJid(jid: string): string {
  return jid.replace(/:\d+@/, "@");
}

/** The id a message's item carries: WhatsApp message ids are unique within one chat only. */
export function whatsappItemId(chatJid: string, messageId: string): string {
  return `${chatJid}:${messageId}`;
}

/**
 * Where a quoted message sits when it is not one of the day's own messages:
 * the UTC day whose document renders it, and whether the account wrote it.
 */
export interface QuotedMessageLocation {
  date: string;
  fromMe: boolean;
  /** The chat id that day is filed under, when it is not this day's. */
  chatJid?: string;
}

/**
 * Build a document title from chat info and date. Callers pass a
 * resolved chat name (1:1 other-party name or derived group name) so
 * titles read e.g. `Anton — 2026-04-23` or
 * `Hugo, Eve, Nora +2 (group) — 2026-04-25` instead of leaking
 * raw JIDs when WhatsApp's `chat.name` is unset or stored as the JID
 * itself.
 */
function buildTitle(
  chat: StoredChat | undefined,
  chatJid: string,
  date: string,
  resolvedChatName?: string,
): string {
  const chatName = resolvedChatName ?? chat?.name ?? chatJid.split("@")[0];
  const suffix = chat?.isGroup ? " (group)" : "";
  return `${chatName}${suffix} — ${date}`;
}

/** A day's title on its first document; later documents say which part they are. */
function partTitle(title: string, part: number): string {
  return part <= 1 ? title : `${title} (part ${part})`;
}

/**
 * Normalize a set of messages from one chat on one day into a DocumentInput.
 * Throws for a day that needs more than one document; a caller that can meet
 * one uses {@link normalizeDayChatParts}.
 */
export function normalizeDayChat(...args: Parameters<typeof normalizeDayChatParts>): DocumentInput {
  const parts = normalizeDayChatParts(...args);
  if (parts.length !== 1) {
    throw new Error(`${args[0]}:${args[1]} renders as ${parts.length} documents, not one`);
  }
  return parts[0];
}

/**
 * Normalize a set of messages from one chat on one day into its documents:
 * one, or several parts for a day past {@link MAX_DAY_PART_CHARS} or with more
 * messages than one document may declare. Every part carries the day's
 * participants; its counts, times and mentions describe the messages it holds.
 */
export function normalizeDayChatParts(
  chatJid: string,
  date: string,
  messages: StoredMessage[],
  chat: StoredChat | undefined,
  contacts: Map<string, StoredContact>,
  providerId: ProviderIdType = ProviderId("whatsapp"),
  sourceId: SourceIdType = SourceId("whatsapp-messages"),
  lidPhoneMap: Map<string, string> = new Map(),
  // Optional pre-built contact index. The caller builds it once per sync page
  // (it depends only on `contacts` and `lidPhoneMap`, which are invariant
  // across the page) to avoid paying O(totalContacts) per day-chat — important
  // now that resync / backfill re-render the whole archive in 200-day-chat pages.
  prebuiltContactIndex?: ContactIndex,
  transcriptionVocabularyEnabled = false,
  // Quoted messages of this chat that other days render, by message id. A
  // reply names such a parent together with that day's document; a quoted
  // message found neither here nor among `messages` is named by no item.
  quotedElsewhere: ReadonlyMap<string, QuotedMessageLocation> = new Map(),
  maxPartChars: number = MAX_DAY_PART_CHARS,
): DocumentInput[] {
  // Classify the chat by JID shape — used in several places below
  // (self-JID handling, 1:1 other-party resolution, group seeding).
  const isGroupJid = chatJid.endsWith("@g.us") || chatJid.endsWith("@broadcast");
  const isOneToOneJid =
    !isGroupJid && (chatJid.endsWith("@s.whatsapp.net") || chatJid.endsWith("@lid"));

  // The contact index, reused by every resolveDisplayName call below so a
  // person whose name is stored under their phone JID or their LID renders
  // with that name whichever of the two a chat or message uses.
  const contactIndex = prebuiltContactIndex ?? buildContactIndex(contacts, lidPhoneMap);

  // Pre-compute self detection. Needed both for the roster pass below
  // and for the group title fallback (which excludes self when deriving
  // a name from participants).
  const {
    phone: selfPhoneEarly,
    bareJid: selfBareJid,
    lidJids: selfLidJids,
    isSelfJid,
  } = whatsappSelfIdentity(sourceId, lidPhoneMap);

  // Resolve the chat name shown in the title. For 1:1 chats: contact
  // name → first non-self senderName → chat.name → JID-aware label.
  // For groups whose chat.name is JID-shaped (Baileys default for
  // groups whose metadata never arrived): top 3 participant names with
  // overflow count.
  const resolvedChatName = isOneToOneJid
    ? resolveOneToOnePartyName(chatJid, messages, chat, contacts, lidPhoneMap, contactIndex)
    : isGroupJid
      ? resolveGroupFallbackName(
          chatJid,
          messages,
          chat,
          contacts,
          lidPhoneMap,
          contactIndex,
          isSelfJid,
        )
      : undefined;

  const title = buildTitle(chat, chatJid, date, resolvedChatName);

  // Collect unique participants. For groups with a known roster, seed from
  // the full member list so people who didn't speak that day still appear.
  const participantSet = new Set<string>();
  if (chat?.isGroup && chat.participants) {
    for (const memberJid of chat.participants) {
      const name = isSelfJid(memberJid)
        ? "You"
        : resolveDisplayName(memberJid, false, "", contacts, chat, lidPhoneMap, contactIndex);
      participantSet.add(name);
    }
  }
  for (const msg of messages) {
    if (msg.type === "system") continue;
    const name = resolveDisplayName(
      msg.senderJid,
      msg.fromMe,
      msg.senderName,
      contacts,
      chat,
      lidPhoneMap,
      contactIndex,
    );
    participantSet.add(name);
  }

  // Separate reactions from regular messages
  const regularMessages = messages.filter((m) => m.type !== "reaction");
  const reactions = messages.filter((m) => m.type === "reaction");

  const senderOf = (msg: StoredMessage): string =>
    resolveDisplayName(
      msg.senderJid,
      msg.fromMe,
      msg.senderName,
      contacts,
      chat,
      lidPhoneMap,
      contactIndex,
    );

  // A message can be an item when its id fits the declaration's bounds and no
  // earlier message of the day carries the same id; any other line is rendered
  // as plain text.
  const itemIds = new Map<StoredMessage, string>();
  const dayMessages = new Map<string, StoredMessage>();
  for (const msg of regularMessages) {
    const id = whatsappItemId(chatJid, msg.id);
    if (!msg.id || id.length > DOCUMENT_ITEM_LIMITS.idChars || dayMessages.has(msg.id)) continue;
    dayMessages.set(msg.id, msg);
    itemIds.set(msg, id);
  }

  const itemFacts = (msg: StoredMessage, id: string, sender: string): DocumentItemFacts => {
    const facts: DocumentItemFacts = { id, at: msg.timestamp * 1000 };
    if (msg.type === "system") {
      // The platform wrote the line; its text is all there is to compare.
      return { ...facts, flags: ["system"], fingerprintOf: msg.text };
    }
    const flags: DocumentItemFlag[] = [];
    if (msg.fromMe) {
      // `senderJid` of an own message is unreliable (the other party's JID in
      // a one-to-one chat), so the owner is named the way the document's
      // "You" participant is: by the account's phone.
      facts.author = {
        name: sender,
        ...(selfPhoneEarly ? { identifiers: [{ kind: "phone", value: selfPhoneEarly }] } : {}),
        isSelf: true,
      };
      flags.push("fromSelf");
    } else {
      const identifiers = whatsappPersonIdentifiers(
        msg.senderJid,
        sourceId,
        lidPhoneMap,
        contactIndex,
      ).filter((identifier) => identifier.value.length <= DOCUMENT_ITEM_LIMITS.identifierChars);
      const named = sender.length > 0 && sender.length <= DOCUMENT_ITEM_LIMITS.nameChars;
      if (named || identifiers.length > 0) {
        facts.author = {
          ...(named ? { name: sender } : {}),
          ...(identifiers.length > 0 ? { identifiers } : {}),
        };
      }
    }
    if (msg.mentionedJids?.some((jid) => isSelfJid(bareJid(jid)))) flags.push("mentionsSelf");
    if (msg.quotedId && msg.quotedId !== msg.id) {
      const sameDay = dayMessages.get(msg.quotedId);
      const elsewhere = sameDay ? undefined : quotedElsewhere.get(msg.quotedId);
      const elsewhereJid = elsewhere?.chatJid ?? chatJid;
      if (sameDay) {
        facts.parent = { id: whatsappItemId(chatJid, msg.quotedId) };
      } else if (
        elsewhere &&
        elsewhere.date !== date &&
        whatsappItemId(elsewhereJid, msg.quotedId).length <= DOCUMENT_ITEM_LIMITS.idChars
      ) {
        // A day split into parts is named by its first document: how another
        // day is split is not known from here.
        facts.parent = {
          id: whatsappItemId(elsewhereJid, msg.quotedId),
          externalId: `${elsewhereJid}:${elsewhere.date}`,
        };
      }
      const quotedBySelf =
        (sameDay?.fromMe ?? elsewhere?.fromMe ?? false) ||
        (msg.quotedSender !== undefined && isSelfJid(bareJid(msg.quotedSender)));
      if (quotedBySelf) flags.push("repliesToSelf");
    }
    if (msg.edited) flags.push("edited");
    if (flags.length > 0) facts.flags = flags;
    if (msg.type === "location" || msg.type === "contact") facts.fingerprintOf = msg.text;
    return facts;
  };

  // Render the body and declare one item per message. The title and the
  // trailing reaction lines belong to no item: a reaction is a mark on another
  // message, not something its sender wrote. `partOf` records the part each
  // message is written into: a block is written after its part's header.
  let writingPart = 1;
  const partOf = new Map<StoredMessage, number>();
  const blocks: ItemizedBlock[] = regularMessages.map((msg) => {
    const sender = senderOf(msg);
    const id = itemIds.get(msg);
    return {
      ...(id === undefined ? {} : { facts: itemFacts(msg, id, sender) }),
      write: (w) => {
        partOf.set(msg, writingPart);
        writeMessage(w, msg, sender, contacts, chat, contactIndex);
      },
    };
  });
  // Reactions follow the messages as a summary, after one blank line.
  reactions.forEach((reaction, index) => {
    const sender = senderOf(reaction);
    blocks.push({
      write: (w) => {
        partOf.set(reaction, writingPart);
        if (index === 0) w.append("\n");
        writeMessage(w, reaction, sender, contacts, chat, contactIndex);
      },
    });
  });
  const externalId = `${chatJid}:${date}`;
  const rendered = renderItemizedParts({
    externalId,
    maxChars: maxPartChars,
    separator: "\n",
    header: (part) => {
      writingPart = part;
      return `# ${partTitle(title, part)}\n\n`;
    },
    blocks,
  });
  // A reply to a message of the same day in another part names that part.
  if (rendered.length > 1) {
    const holder = new Map<string, string>();
    for (const part of rendered) {
      for (const item of part.items.items) holder.set(item.id, part.externalId);
    }
    for (const part of rendered) {
      for (const item of part.items.items) {
        if (!item.parent || item.parent.externalId !== undefined) continue;
        const at = holder.get(item.parent.id);
        if (at !== undefined && at !== part.externalId) item.parent.externalId = at;
      }
    }
  }

  // Build people array from participants
  const participantPhones = new Set<string>();
  const people: PersonMention[] = [];
  const seenJids = new Set<string>();

  // Helper to add a participant by JID
  const addParticipant = (senderJid: string, fromMe: boolean, senderName: string) => {
    if (seenJids.has(senderJid)) return;
    seenJids.add(senderJid);

    const name = resolveDisplayName(
      senderJid,
      fromMe,
      senderName,
      contacts,
      chat,
      lidPhoneMap,
      contactIndex,
    );

    const identifiers = whatsappPersonIdentifiers(
      senderJid,
      sourceId,
      lidPhoneMap,
      contactIndex,
      fromMe,
    );
    const phoneValue = identifiers.find((identity) => identity.kind === "phone")?.value;
    const lidValue = identifiers.find((identity) => identity.kind === "lid")?.value;

    if (phoneValue) participantPhones.add(phoneValue);

    people.push({
      role: "participant",
      name,
      phones: phoneValue ? [phoneValue] : undefined,
      // The shared identity helper has already namespaced the opaque LID.
      lids: lidValue ? [lidValue] : undefined,
    });
  };

  // Always add self as participant
  const selfPhone = selfPhoneEarly;
  people.push({
    role: "participant",
    name: "You",
    phones: selfPhone ? [selfPhone] : undefined,
  });
  if (selfPhone) participantPhones.add(selfPhone);
  // In groups, fromMe messages carry the user's own JID as senderJid
  // (`msg.key.participant`), which may include a device suffix not in
  // selfLidJids — mark it as seen so we don't add self twice. In 1:1
  // chats Baileys reports `senderJid = remoteJid = chatJid` for fromMe
  // messages — i.e. the OTHER party's JID — so the same logic would
  // silently drop the other participant. Skip it for non-groups.
  if (isGroupJid) {
    for (const msg of messages) {
      if (msg.fromMe) {
        seenJids.add(msg.senderJid);
        break;
      }
    }
  }
  // Roster JIDs use bare form (no device suffix) — guard against re-adding self
  // under their phone number when seeding from the group roster.
  if (selfBareJid) seenJids.add(selfBareJid);
  for (const lidJid of selfLidJids) seenJids.add(lidJid);

  // For 1:1 chats, add the other party from the chat JID, using the
  // pre-resolved name so the structured PersonMention carries "Anton"
  // (from message senderName) rather than the chat row's stored JID.
  if (isOneToOneJid) {
    addParticipant(chatJid, false, resolvedChatName ?? "");
  }

  // For groups with a known roster, seed all members before iterating messages
  // so people who didn't speak that day still appear as participants.
  if (chat?.isGroup && chat.participants) {
    for (const memberJid of chat.participants) {
      addParticipant(memberJid, false, "");
    }
  }

  // Add participants from messages. Skip fromMe — self is preadded as
  // "You" above and `msg.senderJid` for fromMe messages is unreliable
  // (Baileys reports `chatJid` for non-groups and may carry a
  // device-suffixed JID for groups), so re-running addParticipant on it
  // either drops the other party (1:1) or fabricates a duplicate self
  // entry under a phone-shaped name.
  for (const msg of messages) {
    if (msg.type === "system") continue;
    if (msg.fromMe) continue;
    addParticipant(msg.senderJid, msg.fromMe, msg.senderName);
  }

  return rendered.map((part) => {
    const partNumber = part.continuation?.part ?? 1;
    const partMessages = messages.filter((m) => partOf.get(m) === partNumber);
    const { content } = part;

    // Extract mentioned emails and phones from content. Drop any mention
    // whose identifier (email or phone) already appears on a participant
    // — the participant entry is canonical and the redundant `mentioned`
    // would just be UI noise and an extra DB row pointing at the same
    // person.
    const partPeople = [...people];
    const seenEmails = new Set(people.flatMap((p) => p.emails ?? []));
    for (const email of extractEmailsFromText(content)) {
      if (seenEmails.has(email)) continue;
      partPeople.push({ role: "mentioned", emails: [email] });
      seenEmails.add(email);
    }
    const seenPhones = new Set(participantPhones);
    for (const phone of extractPhonesFromText(content)) {
      if (seenPhones.has(phone)) continue;
      partPeople.push({ role: "mentioned", phones: [phone], allowPersonCreation: false });
      seenPhones.add(phone);
    }

    // The gateway refuses a declaration with one unsound item whole, so a
    // part whose declaration does not check out goes without one, and says so.
    const problem = documentItemsProblem(content, part.items);
    if (problem) log.warn(`Not declaring the items of ${part.externalId}: ${problem}`);

    return {
      providerId,
      sourceId: sourceId,
      externalId: part.externalId,
      title: partTitle(title, partNumber),
      content,
      contentHash: computeContentHash(content),
      ...(problem ? {} : { items: part.items }),
      ...(part.continuation ? { continuation: part.continuation } : {}),
      metadata: {
        ...(transcriptionVocabularyEnabled
          ? {
              selfAuthoredText: boundedSelfAuthoredText(
                partMessages.flatMap((msg) => {
                  if (!msg.fromMe || msg.deleted) return [];
                  // Prior ASR output is searchable, but must not reinforce its own errors.
                  const text = ["text", "image", "video", "media"].includes(msg.type)
                    ? msg.text
                    : undefined;
                  return text
                    ? [
                        {
                          text,
                          recordedAt: new Date(msg.timestamp * 1000).toISOString(),
                          origin: "written" as const,
                        },
                      ]
                    : [];
                }),
              ),
            }
          : {}),
        sourceUrl: whatsappSourceUrl(chatJid),
        tags: chat?.isGroup ? ["group"] : [],
        documentType: "conversation",
        people: partPeople,
        extra: {
          chatJid,
          conversationId: chatJid,
          chatName: chat?.name,
          isGroup: chat?.isGroup ?? false,
          messageCount: partMessages.filter((m) => m.type !== "reaction").length,
          mediaCount: partMessages.filter((m) =>
            ["image", "video", "audio", "document", "sticker"].includes(m.type),
          ).length,
          participants: Array.from(participantSet),
          date,
        },
      },
      // The first and last of the part's messages in the order they were given.
      sourceCreatedAt: new Date(partMessages[0].timestamp * 1000).toISOString(),
      sourceUpdatedAt: new Date(
        partMessages[partMessages.length - 1].timestamp * 1000,
      ).toISOString(),
    };
  });
}
