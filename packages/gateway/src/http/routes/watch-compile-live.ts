// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A connected app's watch request while it compiles, for the watch's page.
 *
 * - `GET /admin/watch/watches/:id/compile`: the compile's transcript so far
 *   (`LiveCompileDocument`).
 * - `GET /admin/watch/watches/:id/compile/events`: a server-sent event
 *   stream. `event: snapshot` first carries the same document; each
 *   `event: entry` carries one entry, a growing reply re-sending its `seq`;
 *   `event: queue` says how many requests wait ahead of it for a compile
 *   slot, or `null` once it has started;
 *   `event: done` says how the request settled and ends the stream;
 *   `event: beat` keeps a quiet stream alive.
 *
 * Both 404 once the gateway holds nothing for the id — never compiled here,
 * a restart, or long finished — and the watch's stored compile transcript
 * is then the one to read. Admin scope, like the watch page itself.
 */

import { NotFoundError } from "../errors.js";
import { scope } from "../scope.js";
import { noStore } from "./oauth-access-shared.js";
import type { LiveCompileTranscripts, LiveCompileSignal } from "../../watch/compile-live.js";
import type { Context } from "hono";
import type { AppEnv, RouteApp } from "./types.js";

const HEARTBEAT_MS = 25_000;

export interface WatchCompileLiveRoutesDeps {
  readonly isEnabled: () => boolean;
  /** Null when the connection-watch service is not running. */
  readonly transcripts: () => LiveCompileTranscripts | null;
  readonly heartbeatMs?: number;
  /** Whether the credential that opened a stream is still valid; checked on every beat. */
  readonly stillAuthorized?: (c: Context<AppEnv>) => boolean;
}

export function mountWatchCompileLiveRoutes(app: RouteApp, deps: WatchCompileLiveRoutesDeps): void {
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS;
  const stillAuthorized = deps.stillAuthorized ?? (() => true);
  const held = (watchId: string) => {
    const transcripts = deps.isEnabled() ? deps.transcripts() : null;
    const document = transcripts?.read(watchId) ?? null;
    if (!transcripts || !document) throw new NotFoundError("Nothing is compiling for this watch.");
    return { transcripts, document };
  };

  app.get("/admin/watch/watches/:id/compile", noStore, scope.admin(), (c) =>
    c.json(held(c.req.param("id")).document),
  );

  app.get("/admin/watch/watches/:id/compile/events", scope.admin(), (c) => {
    const watchId = c.req.param("id");
    const { transcripts, document } = held(watchId);
    if (document.state === "compiling" && !transcripts.hasRoom()) {
      return c.json(
        { code: "too-many-streams", error: "Too many compile streams are open on this gateway." },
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
        const onSignal = (next: LiveCompileSignal): void => {
          if (next.kind === "entry") write("entry", next.entry);
          else if (next.kind === "queue") write("queue", { queuedAhead: next.queuedAhead });
          else {
            write("done", next.done);
            stop();
          }
        };
        // Subscribed before the snapshot is read, so nothing between the two is lost;
        // an entry seen in both is the same `seq`, which a client upserts.
        const subscribed = transcripts.subscribe(watchId, onSignal);
        const snapshot = transcripts.read(watchId) ?? document;
        write("snapshot", snapshot);
        if (!subscribed) {
          // Finished already, or no slot was left: the snapshot is all there is.
          if (snapshot.state === "done") {
            const { outcome, watchStatus, finishedAt, runId } = snapshot;
            write("done", { outcome, watchStatus, finishedAt, runId });
          }
          stop();
          return;
        }
        unsubscribe = subscribed;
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
