// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The shapes this package reads from the Quo API, version `2026-03-30`, as
 * zod schemas. Everything Quo returns crosses into the package through these:
 * a list envelope that does not parse fails the request, while one message
 * that does not parse is dropped on its own, so a single odd record never
 * stops the rest of the page.
 *
 * Unknown fields are ignored, as Quo's versioning page asks: new response
 * fields ship without a new version. Enumerations this package does not act
 * on (`status`) are read as plain strings for the same reason.
 *
 * https://www.quo.com/docs/2026-03-30/messages/list-messages
 * https://www.quo.com/docs/2026-03-30/messages/get-a-message-by-id
 * https://www.quo.com/docs/2026-03-30/phone-numbers/list-phone-numbers
 * https://www.quo.com/docs/2026-03-30/contacts/search-contacts
 * https://www.quo.com/docs/2026-03-30/calls/list-calls
 * https://www.quo.com/docs/2026-03-30/calls/get-a-call-by-id
 * https://www.quo.com/docs/2026-03-30/calls/list-transcripts-for-a-call
 * https://www.quo.com/docs/2026-03-30/users/list-users
 * (OpenAPI: https://cdn.quo.com/public-api/openphone-public-api-2026-03-30-prod.json)
 */

import { z } from "zod";

const isoInstant = z.string().refine((v) => Number.isFinite(Date.parse(v)), "not a timestamp");

export const quoMessageSchema = z.object({
  id: z.string().regex(/^AC[A-Za-z0-9]+$/),
  from: z.string(),
  to: z.array(z.string()),
  text: z.string(),
  phoneNumberId: z.string().nullish(),
  conversationId: z.string().min(1),
  direction: z.enum(["incoming", "outgoing"]),
  userId: z.string().nullish(),
  status: z.string().min(1),
  createdAt: isoInstant,
  updatedAt: isoInstant.nullish(),
  /** An empty list says the text has no files; no list says nothing about them. */
  media: z.array(z.object({ url: z.string(), type: z.string().nullish() })).nullish(),
});
export type QuoMessage = z.infer<typeof quoMessageSchema>;

export const quoPhoneNumberSchema = z.object({
  id: z.string().min(1),
  phoneNumber: z.string().min(1),
  name: z.string().nullish(),
});
export type QuoPhoneNumber = z.infer<typeof quoPhoneNumberSchema>;

/**
 * One contact from a contact search with `include=properties`. The search
 * returns the contact's phone numbers (and emails) as typed properties; the
 * plain contact list carries no phone number at all.
 */
export const quoContactSchema = z.object({
  id: z.string().min(1),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  company: z.string().nullish(),
  properties: z
    .array(z.object({ type: z.string(), value: z.string() }))
    .nullish()
    .transform((p) => p ?? []),
});
export type QuoContact = z.infer<typeof quoContactSchema>;

export const quoOrganizationSchema = z.object({
  data: z.object({
    id: z.string().regex(/^OR[A-Za-z0-9]+$/),
    name: z.string().nullish(),
  }),
});
export type QuoOrganization = z.infer<typeof quoOrganizationSchema>["data"];

/** Every list endpoint answers `{ data: [...], nextCursor }`. Items are parsed one by one. */
export const quoListEnvelopeSchema = z.object({
  data: z.array(z.unknown()),
  nextCursor: z.string().min(1).nullish(),
});

/**
 * A call's summary, present when the call is listed with `include=summary`.
 * Content is only there once `status` is `completed`; `absent` means none
 * will ever be written.
 */
const quoCallSummarySchema = z.object({
  status: z.string().min(1),
  type: z.string().nullish(),
  summary: z.array(z.string()).nullish(),
  nextSteps: z.array(z.string()).nullish(),
  title: z.string().nullish(),
});

/**
 * The voicemail left on a call, present with `include=voicemail` when one
 * was left. The transcript is null until it is `completed`, and stays null
 * when transcription is off for the number.
 */
const quoCallVoicemailSchema = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
  duration: z.number().nullish(),
  transcript: z.string().nullish(),
});

export const quoCallSchema = z.object({
  id: z.string().regex(/^AC[A-Za-z0-9]+$/),
  phoneNumberId: z.string().nullish(),
  direction: z.enum(["incoming", "outgoing"]),
  status: z.string().min(1),
  participants: z.array(z.object({ phoneNumber: z.string(), actorId: z.string().nullish() })),
  answeredAt: isoInstant.nullish(),
  answeredBy: z.string().nullish(),
  initiatedBy: z.string().nullish(),
  completedAt: isoInstant.nullish(),
  createdAt: isoInstant,
  updatedAt: isoInstant.nullish(),
  duration: z.number().nullish(),
  aiHandled: z.string().nullish(),
  summary: quoCallSummarySchema.nullish(),
  voicemail: quoCallVoicemailSchema.nullish(),
});
export type QuoCall = z.infer<typeof quoCallSchema>;

/** Reading one message or call by its id answers `{ data: … }`. */
export const quoItemEnvelopeSchema = z.object({ data: z.unknown() });

/**
 * One recorded segment's transcript. A call paused and resumed has one per
 * segment, listed oldest first; `dialogue` is filled once `status` is
 * `completed`.
 */
export const quoCallTranscriptSchema = z.object({
  recordingId: z.string().nullish(),
  status: z.string().min(1),
  startTime: isoInstant.nullish(),
  createdAt: isoInstant.nullish(),
  dialogue: z
    .array(
      z.object({
        content: z.string(),
        start: z.number().nullish(),
        end: z.number().nullish(),
        identifier: z.string().nullish(),
        actorId: z.string().nullish(),
      }),
    )
    .nullish()
    .transform((d) => d ?? []),
});
export type QuoCallTranscript = z.infer<typeof quoCallTranscriptSchema>;

/** A member of the workspace, who can answer or place a call. */
export const quoUserSchema = z.object({
  id: z.string().min(1),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
});
export type QuoUser = z.infer<typeof quoUserSchema>;
