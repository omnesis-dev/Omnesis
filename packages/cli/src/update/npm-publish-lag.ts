// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A global npm install tried again while the registry catches up with a
 * publish.
 *
 * For a few minutes after a version is published, npm's registry can list it
 * in the package's metadata while the version's tarball still answers 404,
 * and a dependency's metadata can lag behind a release that requires its new
 * version (ETARGET). A global install resolves the newest dependency in each
 * caret range, so it meets this whenever one of them was published moments
 * earlier, and the same install succeeds once the registry catches up. npm
 * retries a dropped connection or a timeout on its own, but never a 404.
 *
 * The registry usually catches up within seconds, but npm's CDN keeps a 404
 * for a tarball for up to five minutes (it sends `cache-control: public,
 * max-age=300`). Once a 404 is in that cache, every attempt in the next five
 * minutes gets it again, even after the tarball arrives. The pauses in
 * {@link NPM_PUBLISH_LAG_WAITS_SECONDS}, one after each failed attempt, start
 * short for the common case and add up to five and a half minutes, so the last
 * attempt asks after any cached 404 has expired. A version that really is
 * missing still fails within about six minutes, with npm's own error. The
 * installer (`scripts/install.sh`, `npm_install_global`) applies the same
 * policy, with the same pauses, to its own global install.
 */

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { CommandSpec } from "./detect.js";

/** The pause after each failed attempt; one attempt more than there are pauses. */
export const NPM_PUBLISH_LAG_WAITS_SECONDS: readonly number[] = [30, 60, 120, 120];
const NPM_PUBLISH_LAG_ATTEMPTS = NPM_PUBLISH_LAG_WAITS_SECONDS.length + 1;

/** The lines npm writes for a version it lists but does not serve yet. */
const PUBLISH_LAG = /404 Not Found - GET \S+\.tgz|code ETARGET/u;

/** Whether npm output or a debug log shows a version the registry lists but does not serve yet. */
export function isNpmPublishLag(log: string): boolean {
  return PUBLISH_LAG.test(log);
}

function readLogs(dir: string): string {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".log"))
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .join("\n");
  } catch {
    return "";
  }
}

/** A pause that ends early, without an error, when `signal` aborts. */
export const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  delay(ms, undefined, signal ? { signal } : undefined).catch(() => undefined);

interface NpmPublishLagOptions {
  /** An interrupted update stops waiting and returns the last failure. */
  signal?: AbortSignal;
  /** The pause between attempts; resolves early when `signal` aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Tells the operator why the install runs again. */
  notice(message: string): void;
}

/**
 * Run `spec` through `run`, and when the spec is marked `retriesNpmPublishLag`
 * and npm fails on a version it lists but does not serve yet, run it again
 * after a pause, up to {@link NPM_PUBLISH_LAG_ATTEMPTS} times in all. Any
 * other failure, a killed process or an interrupted update returns at once.
 *
 * npm's terminal output is left as it is: the cause is read from the debug
 * log npm writes into a private directory named by `npm_config_logs_dir`. The
 * logs are removed after a success and kept after a failure that wrote them,
 * where npm's error says they are.
 */
export async function runThroughNpmPublishLag<
  T extends { code: number; signal?: NodeJS.Signals | null },
>(
  spec: CommandSpec,
  run: (spec: CommandSpec) => Promise<T>,
  options: NpmPublishLagOptions,
): Promise<T> {
  if (!spec.retriesNpmPublishLag) return run(spec);
  const sleep = options.sleep ?? abortableSleep;
  const logsRoot = mkdtempSync(join(tmpdir(), "omnesis-npm-logs-"));
  // Set once npm wrote a log its error may point at, and cleared by a success.
  let keepLogs = false;
  try {
    for (let attempt = 1; ; attempt += 1) {
      const logsDir = join(logsRoot, `attempt-${attempt}`);
      const outcome = await run({ ...spec, env: { ...spec.env, npm_config_logs_dir: logsDir } });
      if (outcome.code === 0) {
        keepLogs = false;
        return outcome;
      }
      keepLogs ||= existsSync(logsDir);
      if (outcome.signal || options.signal?.aborted || !isNpmPublishLag(readLogs(logsDir))) {
        return outcome;
      }
      if (attempt >= NPM_PUBLISH_LAG_ATTEMPTS) {
        options.notice(
          `npm still could not download a version it lists after ${NPM_PUBLISH_LAG_ATTEMPTS} attempts. ` +
            "A version published in the last few minutes can do this; wait a few minutes and try again.",
        );
        return outcome;
      }
      const seconds = NPM_PUBLISH_LAG_WAITS_SECONDS[attempt - 1]!;
      options.notice(
        "npm lists a version it does not serve yet, which happens for a few minutes after one is " +
          `published (attempt ${attempt} of ${NPM_PUBLISH_LAG_ATTEMPTS}); retrying in ${seconds}s.`,
      );
      await sleep(seconds * 1000, options.signal);
      if (options.signal?.aborted) return outcome;
    }
  } finally {
    if (!keepLogs) rmSync(logsRoot, { recursive: true, force: true });
  }
}
