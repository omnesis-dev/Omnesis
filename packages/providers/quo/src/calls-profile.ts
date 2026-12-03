// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { DocumentEventProfile } from "@omnesis/source-sdk";

/**
 * One document per call, either direction, on any of the workspace's Quo
 * numbers: its summary and next steps, its transcript with speakers, and a
 * voicemail's transcript, once Quo has written them. Everyone on the call is
 * a participant; the workspace's own side is the self LID. Each document is
 * one call, so no field counts messages.
 *
 * Deliberately undeclared: opaque Quo ids (call, user) beyond the number's.
 */
export const quoCallsDocumentProfile: DocumentEventProfile = {
  documentTypes: ["conversation"],
  personRoles: ["participant"],
  metadataFields: [
    {
      path: "extra.direction",
      type: "string",
      description:
        "Whether the call came in to a Quo number (incoming) or was placed from one (outgoing).",
      allowedValues: ["incoming", "outgoing"],
      valueAliases: {
        incoming: ["received", "inbound", "they called"],
        outgoing: ["placed", "outbound", "dialed", "I called"],
      },
    },
    {
      path: "extra.fromSelf",
      type: "boolean",
      description: "True when the workspace placed the call, false when it was called.",
    },
    {
      path: "extra.callStatus",
      type: "string",
      description:
        "Quo's status for the call when it was last read: completed for a call that connected and ended, missed or no-answer for one nobody picked up, and so on.",
      canonicalValues: [
        "completed",
        "missed",
        "no-answer",
        "busy",
        "failed",
        "canceled",
        "abandoned",
        "forwarded",
        "answered",
        "in-progress",
        "ringing",
        "initiated",
        "queued",
      ],
    },
    {
      path: "extra.durationSeconds",
      type: "number",
      description: "How long the call lasted, in seconds.",
    },
    {
      path: "extra.answered",
      type: "boolean",
      description: "Whether the call was answered by anyone, a person or an AI agent.",
    },
    {
      path: "extra.answeredBy",
      type: "string",
      identifiesPeople: true,
      description:
        "The workspace member who answered an incoming call, by name. Absent for outgoing calls, unanswered calls, and members Quo lists without a name.",
    },
    {
      path: "extra.aiHandled",
      type: "boolean",
      description: "True when an AI agent (Quo's Sona) answered the call instead of a person.",
    },
    {
      path: "extra.hasSummary",
      type: "boolean",
      description: "Whether the document includes Quo's summary of the call.",
    },
    {
      path: "extra.hasTranscript",
      type: "boolean",
      description: "Whether the document includes a transcript of the call.",
    },
    {
      path: "extra.hasVoicemail",
      type: "boolean",
      description: "Whether the caller left a voicemail.",
    },
    {
      path: "extra.nextSteps",
      type: "string-array",
      description:
        "Follow-up items Quo derived from the call, one per entry. Absent when Quo wrote none.",
    },
    {
      path: "extra.isGroup",
      type: "boolean",
      semantics: "group-conversation",
      description: "Whether more than one party outside the workspace was on the call.",
    },
    {
      path: "extra.counterparts",
      type: "string-array",
      identifiesPeople: true,
      description:
        "The parties outside the workspace, by number: E.164 for phone numbers, or as Quo reported a withheld caller or short code.",
    },
    {
      path: "extra.quoNumber",
      type: "string",
      identifiesPeople: true,
      description:
        "The workspace's own Quo number the call was on, in E.164 form such as +15550100100.",
    },
    {
      path: "extra.quoNumberId",
      type: "string",
      description:
        "Quo's id (PN…) for the workspace number the call was on. Opaque. Absent when Quo reported no number.",
    },
    {
      path: "extra.quoNumberName",
      type: "string",
      description:
        "The name the workspace gave that Quo number, such as Main line or Support. Absent when the number has none.",
    },
  ],
};
