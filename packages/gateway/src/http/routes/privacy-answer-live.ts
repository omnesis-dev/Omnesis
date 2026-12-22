// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * An answer's agent transcript while its turn runs, for the owner's audit view.
 *
 * - `GET /admin/privacy/answers/:taskId/live`: the transcript so far
 *   (`PrivacyLiveAnswerTranscript`).
 * - `GET /admin/privacy/answers/:taskId/live/events`: a server-sent event
 *   stream. `event: snapshot` first carries the same document;
 *   `event: begin` names the model once the turn reaches it; each
 *   `event: messages` replaces every message from an index on
 *   (`PrivacyLiveAnswerMessages`); `event: done` ends the stream, and the
 *   exchange then carries the stored transcript; `event: beat` keeps a quiet
 *   stream alive.
 *
 * Both 404 when the gateway holds nothing for the task: its turn ended, it
 * ran no turn here, or the gateway restarted. The exchange is then the one to
 * read. Admin scope, like the audit view itself.
 */

import { NotFoundError } from "../errors.js";
import { scope } from "../scope.js";
import { noStore } from "./oauth-access-shared.js";
import type { LiveAnswerSignal, LiveAnswerTranscripts } from "../../privacy/answer-live.js";
import type { Context } from "hono";
import type { AppEnv, RouteApp } from "./types.js";

const HEARTBEAT_MS = 25_000;

export interface PrivacyAnswerLiveRoutesDeps {
  /** Null when the answer boundary is not running. */
  readonly transcripts: () => LiveAnswerTranscripts | null;
  readonly heartbeatMs?: number;
  /** Whether the credential that opened a stream is still valid; checked on every beat. */
  readonly stillAuthorized?: (c: Context<AppEnv>) => boolean;
}

export function mountPrivacyAnswerLiveRoutes(
  app: RouteApp,
  deps: PrivacyAnswerLiveRoutesDeps,
): void {
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS;
  const stillAuthorized = deps.stillAuthorized ?? (() => true);
  const held = (taskId: string) => {
    const transcripts = deps.transcripts();
    const document = transcripts?.read(taskId) ?? null;
    if (!transcripts || !document)
      throw new NotFoundError("No answer is being drafted for this task.");
    return { transcripts, document };
  };

  app.get("/admin/privacy/answers/:taskId/live", noStore, scope.admin(), (c) =>
    c.json(held(c.req.param("taskId")).document),
  );

  app.get("/admin/privacy/answers/:taskId/live/events", scope.admin(), (c) => {
    const taskId = c.req.param("taskId");
    const { transcripts } = held(taskId);
    if (!transcripts.hasRoom()) {
      return c.json(
        { code: "too-many-streams", error: "Too many answer streams are open on this gateway." },
        503,
        { "Retry-After": "10" },
      );
    }
    const encoder = new TextEncoder();
    const signal = c.req.raw.signal;
    let stop: (error?: unknown) => void = () => {};
    const stream = new ReadableStream({
      start(controller) {
        let closed = false;
        let unsubscribe: () => void = () => {};
        let timer: ReturnType<typeof setInterval> | undefined = undefined;
        stop = (error?: unknown): void => {
          if (closed) return;
          closed = true;
          if (timer) clearInterval(timer);
          unsubscribe();
          try {
            if (error !== undefined) controller.error(error);
            else controller.close();
          } catch {
            // Already closed.
          }
        };
        const write = (event: string, data: unknown): void => {
          if (closed) return;
          try {
            controller.enqueue(
              encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
            );
          } catch (error) {
            stop(error);
          }
        };
        const onSignal = (next: LiveAnswerSignal): void => {
          const { kind, ...data } = next;
          write(kind, data);
          if (kind === "done") stop();
        };
        // Reading first brings the document up to date, so the signals that
        // follow the subscription start exactly where the snapshot ends.
        const snapshot = transcripts.read(taskId);
        const subscribed = snapshot ? transcripts.subscribe(taskId, onSignal) : null;
        if (!snapshot || !subscribed) {
          // It ended, or the last slot went, between the checks above and here.
          write("done", { finishedAt: Date.now() });
          stop();
          return;
        }
        unsubscribe = subscribed;
        write("snapshot", snapshot);
        timer = setInterval(() => {
          if (!stillAuthorized(c)) stop();
          else write("beat", {});
        }, heartbeatMs);
        timer.unref?.();
        if (signal?.aborted) stop();
        else signal?.addEventListener("abort", () => stop());
      },
      cancel() {
        stop();
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  });
}
