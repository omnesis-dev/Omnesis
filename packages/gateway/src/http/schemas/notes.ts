// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Request-body schemas for routes mounted in `routes/notes.ts` — the
 * quick-capture "tell the brain" surface over the omnesis-notes ledger.
 */
import { z } from "zod";

import { MAX_TIME_ZONE_LENGTH, normalizeTimeZone } from "@omnesis/core";

// The ceiling is mirrored client-side by the portal's capture page
// (`portal/js/views/capture.js`, MAX_NOTE_LENGTH) and the mobile apps.
const noteText = z
  .string()
  .min(1)
  .max(8192)
  .refine((s) => s.trim().length > 0, "must not be blank");

const isoDateTime = z
  .string()
  .max(64)
  .refine((s) => !Number.isNaN(Date.parse(s)), "must be an ISO 8601 date-time");

const captureTimeZone = z
  .string()
  .min(1)
  .max(MAX_TIME_ZONE_LENGTH)
  .transform((value, ctx) => {
    const normalized = normalizeTimeZone(value);
    if (normalized) return normalized;
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "must be an IANA time zone" });
    return z.NEVER;
  });

/** Capture surface slug, e.g. "cli", "portal", "ios-app", "ios-siri". */
const surfaceSlug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "must be a lowercase slug (a-z, 0-9, hyphens)");

// Fields shared by a text capture and a voice note.
const noteFields = {
  /**
   * Client-supplied idempotency key. A retried capture (e.g. the
   * first attempt timed out after the gateway committed) re-sends
   * the same id and gets the stored entry back instead of creating
   * a duplicate.
   */
  id: z.string().uuid().optional(),
  capturedAt: isoDateTime.optional(),
  capturedTimeZoneId: captureTimeZone.optional(),
  capturedUtcOffsetSeconds: z.number().int().min(-64_800).max(64_800).optional(),
  surface: surfaceSlug.optional(),
  deviceId: z.string().max(128).optional(),
  /** A task capture keeps its context even when delivery was queued offline. */
  taskId: z.string().trim().min(1).max(200).optional(),
  /**
   * WGS-84 capture location. The device attaches it best-effort when
   * location permission is granted and a fix is available (photo
   * parity); every field is optional so a fix-less capture just omits
   * them. `latitude`/`longitude` travel as a pair — the refine below
   * rejects one without the other.
   */
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  /**
   * Reverse-geocoded place name (device-side), e.g. "Paris". Newlines
   * and runs of whitespace are collapsed to single spaces: the place
   * name is folded into the day document's `## HH:MM · …` heading
   * (`render.ts`), which is the structural, deterministic part of the
   * projection — a stray newline would split the heading line.
   */
  placeName: z
    .string()
    .max(200)
    .transform((s) => s.replace(/\s+/g, " ").trim())
    .optional(),
};

/**
 * Cross-field rules both captures share: a location and a capture offset each
 * travel as a pair, and a place name — derived from the coordinate on-device —
 * never arrives without one.
 */
function checkNoteFields(
  b: {
    latitude?: number;
    longitude?: number;
    capturedTimeZoneId?: string;
    capturedUtcOffsetSeconds?: number;
    placeName?: string;
  },
  ctx: z.RefinementCtx,
): void {
  if ((b.latitude === undefined) !== (b.longitude === undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "latitude and longitude must be provided together",
      path: ["latitude"],
    });
  }
  if ((b.capturedTimeZoneId === undefined) !== (b.capturedUtcOffsetSeconds === undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "capturedTimeZoneId and capturedUtcOffsetSeconds must be provided together",
      path: ["capturedTimeZoneId"],
    });
  }
  if (b.placeName !== undefined && b.placeName !== "" && b.latitude === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "placeName requires latitude and longitude",
      path: ["placeName"],
    });
  }
}

// POST /notes
export const createNoteBody = z
  .object({ ...noteFields, text: noteText })
  .strict()
  .superRefine(checkNoteFields);

/**
 * The `note` part of POST /notes/voice: a capture whose text is the device's
 * own transcript, empty when it had none, plus the recording's language.
 */
export const voiceNoteMetadata = z
  .object({
    ...noteFields,
    id: z.string().uuid(),
    text: z.string().max(8192).optional(),
    /** Locale or language tag the audio was recorded in, e.g. "en-GB". */
    language: z.string().max(35).optional(),
    /**
     * The recorded conversation this audio was clipped from, when the owner
     * marked a moment of it; the note's `capturedAt` is the mark.
     */
    recordingId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine(checkNoteFields);
export type CreateNoteBody = z.infer<typeof createNoteBody>;

// PATCH /notes/:id
export const patchNoteBody = z
  .object({
    text: noteText,
  })
  .strict();
export type PatchNoteBody = z.infer<typeof patchNoteBody>;

export const notesProvenanceQuery = z.object({
  day: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
    .refine((day) => {
      const parsed = new Date(`${day}T00:00:00.000Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
    }, "must be a calendar date"),
  timeZone: captureTimeZone.default("UTC"),
});

const enrichment = z.enum(["metadata", "full"]);
const shareItem = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("text"),
    text: z
      .string()
      .max(65536)
      .refine((s) => !!s.trim()),
  }),
  z.strictObject({
    kind: z.literal("url"),
    url: z
      .string()
      .max(8192)
      .refine((value) => {
        try {
          const u = new URL(value);
          return (
            /^https?:\/\//i.test(value) &&
            !u.username &&
            !u.password &&
            !Array.from(value).some((c) => c.charCodeAt(0) < 32)
          );
        } catch {
          return false;
        }
      }),
    title: z.string().max(512).optional(),
    offsetSeconds: z.number().int().min(0).max(604800).optional(),
    enrich: enrichment.or(z.literal("off")).default("off"),
  }),
  z.strictObject({
    kind: z.literal("file"),
    name: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine((s) => !/[\\/]/.test(s) && !Array.from(s).some((c) => c.charCodeAt(0) < 32)),
    mimeType: z
      .string()
      .max(128)
      .toLowerCase()
      .regex(/^[\w.+-]+\/[\w.+-]+$/),
    qrText: z.array(z.string().trim().min(1).max(2048)).max(8).optional(),
    keepOriginal: z.boolean().optional(),
    transcribe: z.boolean().optional(),
  }),
]);
export type ShareItem = z.infer<typeof shareItem>;
export const shareMetadata = z
  .strictObject({
    id: z.string().uuid(),
    capturedAt: isoDateTime,
    capturedTimeZoneId: noteFields.capturedTimeZoneId,
    capturedUtcOffsetSeconds: noteFields.capturedUtcOffsetSeconds,
    appendTo: z.string().uuid().optional(),
    surface: z.enum(["ios-share", "android-share"]),
    text: z.string().max(8192).optional(),
    items: z.array(shareItem).min(1).max(16),
  })
  .superRefine(checkNoteFields);
export const shareRefresh = z.strictObject({
  index: z.number().int().min(0).max(15),
  enrich: enrichment,
});
