// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What each Apple source's documents can be asked about — the document-side
 * counterpart of the analytics schemas in `calendar-schema.ts` /
 * `call-log-schema.ts`.
 *
 * Subscription compilation reads these declarations to turn a natural-language
 * watch condition into a deterministic document predicate, so every entry must
 * describe what the normalizers in this package actually emit. A declared
 * person role or metadata path the source never populates compiles a watch
 * that can never fire, which reads to the operator as a working subscription.
 *
 * Two consequences of that rule are visible below. Apple Notes declares no
 * `extra.isLocked`, because password-protected notes are skipped outright and
 * every emitted note therefore carries `false`. Apple Calendar and Apple Call
 * Log declare no `tags`, because both normalizers always emit an empty tag
 * array. Date-shaped fields (`dueAt`, a contact's birthday, an event's start)
 * are also absent: matching them is a time comparison rather than the value
 * match this contract expresses.
 *
 * Vocabularies describe the source contract. `allowedValues` closes a domain
 * Apple itself closes; `canonicalValues` names the known spellings of a
 * vocabulary that stays open. No value here comes from a user's data.
 */

import { IMESSAGE_CHAT_FIELD } from "./imessage-chat-list.js";
import type { DocumentEventProfile } from "@omnesis/source-sdk";

/**
 * Messaging services that carry an iMessage-app conversation. The normalizer
 * passes Apple's `message.service` through verbatim and falls back to
 * `"iMessage"`, so other services a future macOS emits stay valid.
 */
const MESSAGE_SERVICES = ["iMessage", "SMS", "RCS"];

const MESSAGE_SERVICE_ALIASES: Record<string, string[]> = {
  iMessage: ["imessage", "blue bubble"],
  SMS: ["sms", "text message", "green bubble"],
  RCS: ["rcs", "rich text message"],
};

/** One document per note and per file attached to it; the folder name is the note's only tag. */
export const appleNotesDocumentProfile: DocumentEventProfile = {
  documentTypes: ["note", "attachment"],
  personRoles: ["author"],
  metadataFields: [
    {
      path: "tags",
      type: "string-array",
      description:
        "Name of the Notes folder holding the note. Folders are user-created, so the set of names is open.",
    },
    {
      path: "extra.folder",
      type: "string",
      description: "Notes folder holding the note — the same name the tag carries.",
    },
    {
      path: "extra.isPinned",
      type: "boolean",
      description: "Whether the note is pinned to the top of its folder.",
    },
  ],
};

/** One document per reminder, tagged with its list and its inline hashtags, and one per file attached to it. */
export const appleRemindersDocumentProfile: DocumentEventProfile = {
  documentTypes: ["reminder", "attachment"],
  personRoles: ["author"],
  metadataFields: [
    {
      path: "tags",
      type: "string-array",
      description:
        "The reminder's list name followed by its inline hashtags. Both are user-created, so the set of values is open.",
    },
    {
      path: "extra.list",
      type: "string",
      description: "Name of the Reminders list the reminder belongs to.",
    },
    {
      path: "extra.hashtags",
      type: "string-array",
      description:
        "Inline hashtags on the reminder, lowercased with the leading '#' removed. Absent when the reminder has none.",
    },
    {
      path: "extra.completed",
      type: "boolean",
      description: "Whether the reminder is checked off.",
    },
    {
      path: "extra.flagged",
      type: "boolean",
      description: "Whether the reminder carries the Reminders flag.",
    },
    {
      path: "extra.priority",
      type: "string",
      description:
        "Priority set on the reminder. Absent when it has none; a priority outside the three Reminders levels appears as its raw number.",
      canonicalValues: ["high", "medium", "low"],
      valueAliases: {
        high: ["urgent", "top priority"],
        low: ["minor"],
      },
    },
  ],
};

/**
 * One document per chat per calendar day, holding that day's messages. Every
 * chat member is a participant — including people who said nothing that day —
 * and email addresses or phone numbers written in the messages are mentioned.
 */
export const appleIMessageDocumentProfile: DocumentEventProfile = {
  documentTypes: ["conversation"],
  personRoles: ["participant", "mentioned"],
  // Filters read two things every stored conversation already holds, so both
  // declare version 0: the chat's identifier, and the participants' phone
  // numbers (E.164) and email addresses (lowercase). A day lists the members
  // known when it was written, so a person filter also reads the chat's
  // members from the published list.
  personFilter: {
    minVersion: 0,
    roles: ["participant"],
    identifiers: ["phone", "email"],
    membersOf: IMESSAGE_CHAT_FIELD,
  },
  // Each message of the day is an item named by Messages' own guid for it.
  // An inline reply names the message it answers; mentions are not read, so
  // no item says it mentions the owner.
  items: {
    noun: "message",
    authored: true,
    threaded: true,
    flags: ["fromSelf", "repliesToSelf", "edited", "system"],
  },
  metadataFields: [
    {
      path: "tags",
      type: "string-array",
      description: "Messaging service the day's conversation was carried over.",
      canonicalValues: MESSAGE_SERVICES,
      valueAliases: MESSAGE_SERVICE_ALIASES,
    },
    {
      path: "extra.service",
      type: "string",
      description: "Messaging service carrying the conversation — the same value the tag carries.",
      canonicalValues: MESSAGE_SERVICES,
      valueAliases: MESSAGE_SERVICE_ALIASES,
    },
    {
      path: "extra.isGroup",
      type: "boolean",
      description: "Whether the chat has more than one other member.",
      semantics: "group-conversation",
    },
    {
      path: "extra.messageCount",
      type: "number",
      description: "Number of messages exchanged in the chat that day, excluding reactions.",
      semantics: "message-count",
    },
    {
      path: "extra.chatName",
      type: "string",
      // A one-to-one chat has no group name, so this holds the other party's
      // own display name — the same value that becomes their participant name.
      identifiesPeople: true,
      description: "Name given to the chat, as group chats usually have. Absent when it has none.",
    },
    {
      path: "extra.chatGuid",
      type: "string",
      description:
        "Messages' own identifier of the chat (chat.guid, such as iMessage;-;+15550100001), the one Messages automation addresses a chat by. Embeds the other party's handle for a one-to-one chat. Opaque to a person; never parsed for meaning. Absent when the database reports none.",
      identifiesPeople: true,
    },
    {
      path: "extra.direction",
      type: "string",
      description:
        "Whether the account owner sent anything in this day's conversation (sent) or only others did (received).",
      allowedValues: ["sent", "received"],
    },
    {
      path: "extra.selfMessageCount",
      type: "number",
      description: "How many of the day's messages, reactions excluded, the owner sent.",
    },
    {
      path: "extra.lastMessageFromSelf",
      type: "boolean",
      description:
        "Whether the newest message of the day, reactions excluded, was sent by the owner. False means the other side spoke last.",
    },
    {
      path: "extra.lastSelfMessageAt",
      type: "string",
      description: "ISO time of the owner's newest message of the day. Absent when they sent none.",
    },
    {
      path: "extra.lastSelfMessageDelivered",
      type: "boolean",
      description:
        "Whether Messages marked the owner's newest message of the day delivered. Absent when they sent none or the database has no delivery state.",
    },
    {
      path: "extra.lastSelfMessageRead",
      type: "boolean",
      description:
        "Whether the recipient has read the owner's newest message of the day. Absent when they sent none or the database has no read state.",
    },
    {
      path: "extra.unreadCount",
      type: "number",
      description:
        "How many of the day's incoming messages the owner has not read. Absent when the database has no read state.",
    },
    {
      path: "extra.lastReadAt",
      type: "string",
      description:
        "ISO time the owner last read an incoming message of the day. Absent when none was read or the database has no read time.",
    },
    {
      path: "extra.editedMessageCount",
      type: "number",
      description: "How many of the day's messages were edited after being sent.",
    },
    {
      path: "extra.retractedMessageCount",
      type: "number",
      description: "How many of the day's messages were unsent.",
    },
    {
      path: "extra.lastMessageGuid",
      type: "string",
      description:
        "Messages' guid of the newest message of the day. Opaque; a connector replies in the thread of it.",
    },
    {
      path: "extra.lastIncomingMessageGuid",
      type: "string",
      description:
        "Messages' guid of the newest message the owner received that day: what a reply answers. Absent when they received none.",
    },
    {
      path: "extra.messageGuids",
      type: "string-array",
      description:
        "Guids of the day's newest 25 messages, oldest first. The same messages, with the sender's handle (handleId), direction, reply and thread-originator guids, read, delivered, edited and unsent state, sit under extra.messages, a list of objects that is read rather than filtered on.",
    },
    {
      path: IMESSAGE_CHAT_FIELD,
      type: "string",
      // A one-to-one chat's identifier is the other party's own phone number
      // or email address.
      identifiesPeople: true,
      description:
        "Messages' identifier for the chat. Every day of the same conversation repeats it, so it identifies a conversation across documents.",
      filter: {
        capability: "membership",
        minVersion: 0,
        scope: "global",
        noun: { one: "conversation", many: "conversations" },
        picker: "search",
        listsMembers: true,
      },
    },
  ],
};

/** One document per contact card. */
export const appleContactsDocumentProfile: DocumentEventProfile = {
  documentTypes: ["contact"],
  personRoles: ["contact"],
  metadataFields: [
    {
      path: "extra.organization",
      type: "string",
      description: "Company on the contact card. Absent when the card names none.",
    },
    {
      path: "extra.jobTitle",
      type: "string",
      description: "Job title on the contact card. Absent when the card names none.",
    },
    {
      path: "extra.department",
      type: "string",
      description: "Department on the contact card. Absent when the card names none.",
    },
    {
      path: "extra.isMe",
      type: "boolean",
      description: "Whether this is the address book's own card for its owner.",
    },
  ],
};

/**
 * One document per event. The organizer is the author, invitees are attendees,
 * and addresses written in the event notes are mentioned.
 */
export const appleCalendarDocumentProfile: DocumentEventProfile = {
  documentTypes: ["event"],
  personRoles: ["author", "attendee", "mentioned"],
  metadataFields: [
    {
      path: "extra.calendarName",
      type: "string",
      description: "Name of the calendar the event sits on.",
    },
    {
      path: "extra.location",
      type: "string",
      description:
        "Where the event takes place — its location name, or the street address when it has no name. Absent when the event has no location.",
    },
    {
      path: "extra.status",
      type: "string",
      description: "Confirmation status of the event. Absent when the event carries no status.",
      allowedValues: ["confirmed", "tentative", "cancelled"],
      valueAliases: {
        tentative: ["maybe", "unconfirmed", "provisional"],
        cancelled: ["canceled", "called off"],
      },
    },
    {
      path: "extra.allDay",
      type: "boolean",
      description: "Whether the event spans whole days rather than a time range.",
    },
    {
      path: "extra.conferenceUrl",
      type: "string",
      description:
        "Video-meeting link attached to the event, detected in its notes, or its URL field. Absent when it has none.",
    },
    {
      path: "extra.recurrence",
      type: "string",
      description:
        "Human-readable description of how the event repeats. Absent for one-off events.",
    },
  ],
};

/**
 * One document per calendar day, aggregating that day's phone and FaceTime
 * calls. Everyone on a call that day is a participant, the account owner
 * included.
 */
export const appleCallLogDocumentProfile: DocumentEventProfile = {
  documentTypes: ["call-log"],
  personRoles: ["participant"],
  // Each call is an item: the owner's when they placed it, the peer's when
  // they received it.
  items: { noun: "call", authored: true, threaded: false, flags: ["fromSelf"] },
  metadataFields: [
    {
      path: "extra.callCount",
      type: "number",
      description: "Calls placed or received on the day this document covers.",
    },
    {
      path: "extra.totalDurationSeconds",
      type: "number",
      description: "Seconds spent on connected calls that day; missed calls contribute nothing.",
    },
  ],
};

/** One document per day, aggregating carrier voicemail and every caller. */
export const appleVoicemailDocumentProfile: DocumentEventProfile = {
  documentTypes: ["voicemail"],
  personRoles: ["participant"],
  // Each voicemail is an item whose author is its caller and whose words are
  // its transcript.
  items: { noun: "voicemail", authored: true, threaded: false, flags: [] },
  metadataFields: [
    {
      path: "extra.voicemailCount",
      type: "number",
      description: "Carrier voicemails received on the day this document covers.",
    },
    {
      path: "extra.totalDurationSeconds",
      type: "number",
      description: "Combined duration in seconds of the day's voicemails.",
    },
    {
      path: "extra.transcriptCount",
      type: "number",
      description: "Voicemails for which Phone.app has supplied a transcript.",
    },
  ],
};
