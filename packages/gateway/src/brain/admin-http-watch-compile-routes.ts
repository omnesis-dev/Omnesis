// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One watch compile and its transcript, for the Watches pages.
 *
 * Every compile is a run in the cognition ledger, which the Brain's debug
 * pages read. Those pages answer only while the Brain is visible, and Watches
 * runs without the Brain, so a watch's own page could link to a transcript
 * nobody could open. These routes serve compile runs, and nothing else, under
 * the Watches feature instead: the same rows and transcript files, read
 * through the same query service.
 */

import { refusalSentence, type RefusalCode } from "@omnesis/watch";
import { NotFoundError } from "../http/errors.js";
import { scope } from "../http/scope.js";
import { iso, transcriptRefDto } from "./admin-http-shared.js";
import { parseCognitionSubscriptionCompileRunPayload } from "./run-payloads.js";
import type { RouteApp } from "../http/routes/types.js";
import type { CognitionAdminQueryService } from "./cognition-admin-query-service.js";

export function mountWatchCompileRoutes(
  app: RouteApp,
  query: CognitionAdminQueryService,
  isWatchesEnabled: () => boolean,
): void {
  const compileRun = (id: string) => {
    if (!isWatchesEnabled()) throw new NotFoundError("Not found");
    const run = query.getRun(id);
    if (!run || run.kind !== "subscription_compile") throw new NotFoundError("Compile not found");
    return run;
  };

  app.get("/admin/watch/compiles/:id", scope.admin(), async (c) => {
    const run = compileRun(c.req.param("id"));
    const payload = parseCognitionSubscriptionCompileRunPayload(run.payload);
    const refusalCodes = (payload?.refusalCodes ?? []) as RefusalCode[];
    const transcripts = await query.listTranscriptsForRun(run.id);
    return c.json({
      compile: {
        id: run.id,
        status: run.status,
        failureCode: run.failureCode,
        request: payload?.request ?? null,
        authoredBy: payload?.authoredBy ?? null,
        attempts: payload?.attempts ?? null,
        refusals: refusalCodes.map((code) => ({ code, sentence: refusalSentence(code) })),
        startedAt: iso(run.enqueuedAt),
        finishedAt: iso(run.completedAt),
        model: await compileModel(query, transcripts.items[0]?.fileName),
      },
      transcripts: transcripts.items.map(transcriptRefDto),
    });
  });

  app.get("/admin/watch/compiles/:id/transcripts/:fileName", scope.admin(), async (c) => {
    const run = compileRun(c.req.param("id"));
    const ref = query.transcriptRef(c.req.param("fileName"));
    if (!ref || ref.runId !== run.id) throw new NotFoundError("Transcript not found");
    try {
      return c.json({ transcript: await query.loadTranscript(ref.fileName) });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new NotFoundError("Transcript not found");
      }
      throw err;
    }
  });
}

/**
 * The model assignment a compile ran on, as its stored transcript names it;
 * null when it has no transcript or one written before transcripts named it.
 */
async function compileModel(
  query: CognitionAdminQueryService,
  fileName: string | undefined,
): Promise<string | null> {
  if (fileName === undefined) return null;
  try {
    const model = (await query.loadTranscript(fileName)).model;
    return typeof model === "string" && model.length > 0 ? model : null;
  } catch {
    return null;
  }
}
