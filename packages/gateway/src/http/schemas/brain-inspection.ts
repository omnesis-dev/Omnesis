// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

export const knowledgeHistoryQuery = z.object({
  beforeRevision: z
    .string()
    .max(16)
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .refine(Number.isSafeInteger)
    .optional(),
});

export const recordInspectionBody = z
  .object({
    id: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/),
  })
  .strict();

export const answerChecksQuery = z
  .object({
    cursor: z
      .string()
      .max(512)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
  })
  .strict();

export const questionIndexBody = z
  .object({
    view: z.enum(["all", "questions", "pending", "leads"]).default("all"),
    kind: z.enum(["wiki", "loop", "doc_annotation", "person_annotation"]).optional(),
    q: z.string().trim().max(240).optional(),
    id: z.string().min(1).max(512).optional(),
    cursor: z.string().min(1).max(2048).optional(),
    limit: z.number().int().min(1).max(12).default(8),
  })
  .strict();
