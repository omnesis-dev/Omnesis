// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a watch may ask about an Outlook document.
 *
 * A profile is the wire contract of a normalizer: every field it declares must
 * actually be written, with the vocabulary stated here. The watch journal
 * projects a document's metadata strictly through this declaration, so a field
 * that is not declared is simply absent at evaluation time — a condition
 * referencing it compiles into a predicate that can never match, and fails
 * silently rather than loudly. The tests beside this file pin each declared
 * path against real normalizer output so the two cannot drift.
 */

import type { DocumentEventProfile } from "@omnesis/source-sdk";

/**
 * The output revision from which an Outlook Email record carries the id of
 * its folder.
 */
export const OUTLOOK_EMAIL_FILTER_REVISION = 2;

/**
 * The source's version. Revision 2 writes what the filters compare; revision
 * 3 writes an attachment's text that is longer than one document carries as
 * further documents instead of cutting it; revision 4 writes a document for a
 * picture without text, saying what it is.
 */
export const OUTLOOK_EMAIL_OUTPUT_REVISION = 4;

/** Profile path of the folder an Outlook message sits in. */
export const OUTLOOK_EMAIL_FOLDER_FIELD = "extra.folderId";

export const outlookEmailDocumentEventProfile: DocumentEventProfile = {
  rereadLimit:
    "A reread covers the folders currently available to the account, excluding Deleted Items and Junk Email and their subfolders. Messages outside those folders or your configured history cutoff are not refreshed.",
  documentTypes: ["email", "attachment"],
  // The sender and every To, Cc and Bcc recipient by lowercased address;
  // addresses and phone numbers in the body are mentions, and so are the
  // recipients on a picture without text.
  personRoles: ["sender", "recipient", "mentioned"],
  metadataFields: [
    {
      path: OUTLOOK_EMAIL_FOLDER_FIELD,
      type: "string",
      description:
        "Graph's own id for the mail folder the message sits in. An id stays the same when its folder is renamed or moved; moving the message itself makes it a new record. Opaque: never shown to a person. Attachment documents carry none; an attachment is filed with its message.",
      filter: {
        capability: "tree",
        minVersion: OUTLOOK_EMAIL_FILTER_REVISION,
        scope: "global",
        noun: { one: "folder", many: "folders" },
        levels: [{ one: "folder", many: "folders" }],
        picker: "tree",
        inside: { one: "folder", many: "folders" },
      },
    },
  ],
  // A message involves whoever sent it and whoever it was addressed to, each
  // by address; nothing is read from the rest of its conversation.
  personFilter: {
    minVersion: OUTLOOK_EMAIL_FILTER_REVISION,
    roles: ["sender", "recipient"],
    identifiers: ["email", "domain"],
  },
};

/**
 * Revision 3 adds the owner’s invitation response; revision 4 names an event's
 * attached files in its text and writes a document for the content of each.
 * Every stored event already carries the id of its calendar, so the calendar
 * filter reads records of any revision.
 */
export const OUTLOOK_CALENDAR_OUTPUT_REVISION = 4;

/** Profile path of the calendar an Outlook event belongs to. */
export const OUTLOOK_CALENDAR_FIELD = "extra.calendarId";

export const outlookCalendarDocumentEventProfile: DocumentEventProfile = {
  // One document per event, plus one per attached file whose text was read and
  // per picture that holds none. The files of a recurring event have theirs
  // under one of its occurrences.
  documentTypes: ["event", "attachment"],
  // The organizer is recorded as the event's author, invitees as attendees,
  // and email addresses or phone numbers in the body as mentions.
  personRoles: ["author", "attendee", "mentioned"],
  metadataFields: [
    {
      path: "extra.status",
      type: "string",
      description:
        "The event's lifecycle state. A cancelled event is retracted from the index rather than written, so only a confirmed one reaches a document.",
      allowedValues: ["confirmed"],
    },
    {
      path: "extra.selfResponseStatus",
      type: "string",
      description:
        "The account owner's RSVP on their own calendar. An unanswered invitation has needsAction. Shared calendars omit this field.",
      allowedValues: ["needsAction", "declined", "tentative", "accepted"],
    },
    {
      path: "extra.showAs",
      type: "string",
      description:
        "How the event marks the calendar's availability — Outlook's own axis, separate from whether the event exists. A free block is a placeholder rather than a commitment; out-of-office and working-elsewhere are whole-day states rather than meetings.",
      allowedValues: ["free", "tentative", "busy", "oof", "workingElsewhere", "unknown"],
      valueAliases: {
        tentative: ["provisional", "not yet confirmed", "penciled in"],
        oof: ["out of office", "away", "on leave", "annual leave"],
        workingElsewhere: ["working remotely", "working from home", "offsite"],
        free: ["available", "not busy", "a placeholder"],
      },
    },
    {
      path: "extra.allDay",
      type: "boolean",
      description:
        "True for an entry that occupies whole days rather than a time range — an observance, a leave day, a birthday. False for a meeting with a start and an end.",
    },
    {
      path: "extra.iCalUID",
      type: "string",
      description:
        "RFC 5545 identifier for the event — the same value every system that exposes it uses, including ICS invitations delivered by email. Stable across edits: moving an event changes its time, not this. It is what a condition about one particular event has to be written against, since a title can be shared and a time is the thing being watched for. Opaque: never shown to a person and never parsed for meaning.",
    },
    {
      path: OUTLOOK_CALENDAR_FIELD,
      type: "string",
      description:
        "Graph's own id for the calendar the event lives on. An id stays the same when its calendar is renamed. Opaque: the name is in `calendarName`.",
      filter: {
        capability: "membership",
        minVersion: 0,
        scope: "global",
        noun: { one: "calendar", many: "calendars" },
        picker: "search",
      },
    },
    {
      path: "extra.calendarName",
      type: "string",
      // A calendar shared in from another mailbox is usually named after its
      // owner, so filtering on this names a human as surely as an attendee
      // filter does.
      identifiesPeople: true,
      description:
        "Display name of the calendar the event lives on, as its owner named it — the way to distinguish a work calendar from a personal, shared, or subscribed one. Absent when the calendar has no name.",
    },
    {
      path: "extra.location",
      type: "string",
      description:
        "Location text exactly as entered on the event: a room, a street address, or a meeting link. Absent when the event has none.",
    },
  ],
};
