// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Encrypts the operator's prose and the gateway's chat and Brain history at
 * rest, in the background, on an installation whose secret files must be
 * encrypted (`secretFileEncryptionRequired`).
 *
 * Every writer of these files already encrypts on such an installation, and
 * every reader accepts both an envelope and the plaintext an older build left
 * behind. So nothing here gates startup or serving: the job only converts
 * files that predate the requirement, one at a time, while the gateway runs.
 *
 * - **Once, then cheaply.** A pass that examined every file records its time in
 *   `content-protection.json`. A later start still lists the directories and
 *   `lstat`s each entry (which re-checks the safety rules below), but opens only
 *   files modified or relinked since that time — the only way new plaintext can appear is a
 *   build that predates the requirement writing here. A file is recognised as
 *   protected by the envelope's first bytes, never by parsing it.
 * - **Resumable.** Each file is converted on its own through a private staging
 *   file and a rename, so a crash leaves either the old file or the new one.
 *   A pass that did not finish simply runs again on the next start.
 * - **Never overwrites newer content.** The staged envelope replaces the file
 *   only if the file is still the one that was read (same inode, size and
 *   modification time); a chat write that landed in between wins. Chat files are
 *   additionally converted under the conversation store's own lock.
 * - **Never follows a link, never stops the gateway.** A linked directory, a
 *   linked, hard-linked or non-regular file, or prose larger than its reader
 *   accepts is left exactly as it is and reported as a problem the owner can
 *   see in `omnesis doctor` and `GET /status`; the rest of the library is still
 *   protected. History exceeding 8 MiB is also reported and left readable,
 *   bounding main-thread encoding work. A locked keyring pauses the job.
 */

import { constants as fsConstants, lstatSync, renameSync, unlinkSync, type Stats } from "node:fs";
import { lstat, open, readdir, realpath, rm, statfs, unlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  atomicWriteFile,
  createLogger,
  isEncryptedSecretFile,
  OPERATOR_INSTRUCTIONS_FILENAME,
  SECRET_FILE_ENVELOPE_PREFIX,
  secretFileEncryptionRequired,
  secretFileWritesEncrypted,
  serializeSecretFileValue,
  type SecretFileOptions,
} from "@omnesis/core";
import { MAX_MANAGED_PROSE_SERIALIZED_BYTES } from "./managed-prose-limits.js";

const log = createLogger("gateway:content-protection");

/** Where a finished pass is recorded, relative to the config directory. */
export const CONTENT_PROTECTION_STATE_FILE = "content-protection.json";
const STATE_VERSION = 1;
/** Suffix of the staging file an envelope is written to before it replaces its original. */
const STAGING_SUFFIX = ".protecting";
/** Files examined between yields to the event loop, and between progress lines. */
const BATCH_SIZE = 200;
const PROGRESS_INTERVAL_MS = 30_000;
/** Modification times within this of the recorded pass are examined again. */
const MTIME_SLACK_MS = 2_000;
/** Problems kept for display; past this the pass still skips every unsafe file. */
const MAX_PROBLEMS = 100;
/** Bounds plaintext decoding, base64 and JSON serialization on the main thread. */
const MAX_BACKGROUND_HISTORY_BYTES = 8 * 1024 * 1024;

export type ContentProtectionState =
  "not-required" | "pending" | "running" | "complete" | "blocked";

export type ContentProtectionProblemCode =
  | "linked-directory"
  | "linked-file"
  | "hard-linked-file"
  | "not-regular-file"
  | "too-large"
  | "unreadable"
  | "key-unavailable"
  | "insufficient-storage";

export interface ContentProtectionProblem {
  code: ContentProtectionProblemCode;
  /** Config-relative path of the file or directory concerned. */
  path: string;
  message: string;
}

export interface ContentProtectionStatus {
  state: ContentProtectionState;
  /** Files examined by the current or last pass. */
  examined: number;
  /** Files this pass found in the protected directories. */
  total: number;
  /** Files this pass converted from plaintext. */
  encrypted: number;
  problems: ContentProtectionProblem[];
  /** When a pass last examined every file, as an ISO timestamp. */
  completedAt: string | null;
}

/** Runs one conversion with the owning store's writes excluded. */
type Exclusive = <T>(fn: () => Promise<T>) => Promise<T>;

interface Group {
  /** Config-relative directory, or null for files directly in the config directory. */
  directory: string | null;
  /** Whether a name in the directory is one of this group's files. */
  matches: (name: string) => boolean;
  /** Prose has a size its reader accepts; history has none. */
  maxBytes: number | null;
  exclusive?: Exclusive;
}

interface Candidate {
  path: string;
  group: Group;
}

export interface ContentProtectionOptions {
  secretOptions?: SecretFileOptions;
  /** Serializes chat-file conversions with the conversation store's writes. */
  conversationsExclusive?: Exclusive;
  batchSize?: number;
  /** Leave the gateway's write-admission disk floor intact, including staging. */
  minFreeDiskBytes?: () => number;
}

export class ContentProtection {
  private readonly secretOptions: SecretFileOptions;
  private readonly batchSize: number;
  private readonly groups: Group[];
  private status_: ContentProtectionStatus;
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly configDir: string,
    private readonly options: ContentProtectionOptions = {},
  ) {
    this.secretOptions = { ...options.secretOptions, configDir };
    this.batchSize = options.batchSize ?? BATCH_SIZE;
    const prose = (name: string) => name === OPERATOR_INSTRUCTIONS_FILENAME;
    const history = (name: string) =>
      name.endsWith(".json") || /^\.summary-index\.v\d+$/u.test(name);
    this.groups = [
      { directory: null, matches: prose, maxBytes: MAX_MANAGED_PROSE_SERIALIZED_BYTES },
      {
        directory: "sweeps",
        matches: (name) => name.endsWith(".md"),
        maxBytes: MAX_MANAGED_PROSE_SERIALIZED_BYTES,
      },
      {
        directory: "conversations",
        matches: history,
        maxBytes: null,
        exclusive: options.conversationsExclusive,
      },
      { directory: join("briefs", "transcripts"), matches: history, maxBytes: null },
    ];
    this.status_ = {
      state: secretFileEncryptionRequired(configDir) ? "pending" : "not-required",
      examined: 0,
      total: 0,
      encrypted: 0,
      problems: [],
      completedAt: null,
    };
  }

  status(): ContentProtectionStatus {
    return { ...this.status_, problems: [...this.status_.problems] };
  }

  /**
   * Start a pass in the background; the returned promise settles when it ends
   * and never rejects. Calling it while a pass runs returns that pass.
   */
  start(): Promise<void> {
    this.running ??= this.run()
      .catch((error: unknown) => {
        log.error(`Encrypting history at rest stopped: ${errorMessage(error)}`);
        this.status_.state = "blocked";
        this.problem("unreadable", ".", `The protection pass stopped: ${errorMessage(error)}`);
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  /** Stop after the file in progress; resolves once the pass has ended. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.running;
  }

  private async run(): Promise<void> {
    if (!secretFileEncryptionRequired(this.configDir)) {
      this.status_.state = "not-required";
      return;
    }
    const previous = await this.readState();
    this.status_ = {
      state: "running",
      examined: 0,
      total: 0,
      encrypted: 0,
      problems: [],
      completedAt: previous === null ? null : new Date(previous).toISOString(),
    };
    const started = Date.now();
    const candidates = await this.candidates();
    this.status_.total = candidates.length;
    const since = previous === null ? null : previous - MTIME_SLACK_MS;
    if (since === null)
      log.info(
        `Encrypting chat and Brain history at rest in the background: ${candidates.length} files to examine`,
      );

    let keyChecked = false;
    let lastProgress = started;
    for (let i = 0; i < candidates.length; i++) {
      if (this.stopped) return;
      const candidate = candidates[i]!;
      let outcome: Awaited<ReturnType<ContentProtection["examine"]>>;
      try {
        outcome = await this.examine(candidate, since, async () => {
          if (!keyChecked) {
            keyChecked = true;
            if (!(await secretFileWritesEncrypted(this.secretOptions))) return false;
          }
          return true;
        });
      } catch (error) {
        // A store that closed under a stopping gateway refuses further work.
        if (this.stopped) return;
        this.problem(
          "unreadable",
          this.relative(candidate.path),
          "This file could not be encrypted. Check that the gateway can read and write it, then restart the gateway to retry.",
        );
        log.warn(
          `Encrypting history at rest skipped ${this.relative(candidate.path)}: ${errorMessage(error)}`,
        );
        outcome = "skipped";
      }
      this.status_.examined = i + 1;
      if (outcome === "encrypted") this.status_.encrypted += 1;
      if (outcome === "key-unavailable") {
        this.status_.state = "blocked";
        this.problem(
          "key-unavailable",
          this.relative(candidate.path),
          "Some chat history and instructions are still stored unencrypted because the library's encryption key could not be read. Unlock the keyring and restart the gateway to finish encrypting them.",
        );
        log.warn(
          `Encrypting history at rest paused: the library's encryption key could not be read (${i} of ${candidates.length} files examined)`,
        );
        return;
      }
      if ((i + 1) % this.batchSize === 0) {
        await new Promise((resolve) => setImmediate(resolve));
        if (Date.now() - lastProgress >= PROGRESS_INTERVAL_MS) {
          lastProgress = Date.now();
          log.info(
            `Encrypting history at rest: ${i + 1} of ${candidates.length} files examined, ${this.status_.encrypted} encrypted`,
          );
        }
      }
    }
    // Every file present when the pass listed its directories was examined, and
    // every write since went through a writer that encrypts, so the end of the
    // pass is the point from which a later start needs to look again.
    const finished = Date.now();
    // A failed file must be retried even when its timestamps never change.
    // Keep the previous watermark until every file can be protected.
    if (this.status_.problems.length === 0) await this.writeState(finished);
    this.status_.state = "complete";
    this.status_.completedAt = new Date(finished).toISOString();
    const elapsed = finished - started;
    if (since === null || this.status_.encrypted > 0) {
      const summary =
        this.status_.problems.length > 0
          ? "History protection pass finished"
          : "History at rest is encrypted";
      log.info(
        `${summary}: ${candidates.length} files examined, ${this.status_.encrypted} encrypted in ${elapsed}ms`,
      );
    }
    for (const problem of this.status_.problems)
      log.warn(`Not encrypted at rest: ${problem.path}: ${problem.message}`);
  }

  /** Every file the pass covers, after the directory-level safety checks. */
  private async candidates(): Promise<Candidate[]> {
    const out: Candidate[] = [];
    const root = await realpath(this.configDir);
    for (const group of this.groups) {
      if (group.directory === null) {
        const path = join(this.configDir, OPERATOR_INSTRUCTIONS_FILENAME);
        if (await lstat(path).catch(() => null)) out.push({ path, group });
        continue;
      }
      const directory = join(this.configDir, group.directory);
      let names: string[];
      try {
        const stat = await lstat(directory);
        if (
          stat.isSymbolicLink() ||
          !stat.isDirectory() ||
          (await realpath(directory)) !== join(root, group.directory)
        ) {
          this.problem(
            "linked-directory",
            group.directory,
            "This folder is a link or not a regular folder, so Omnesis does not encrypt what it holds. Replace the link with the folder itself to encrypt its contents.",
          );
          continue;
        }
        names = await readdir(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      for (const name of names) {
        if (name.endsWith(STAGING_SUFFIX)) {
          await rm(join(directory, name), { force: true });
          continue;
        }
        if (group.matches(name)) out.push({ path: join(directory, name), group });
      }
    }
    return out;
  }

  /**
   * Convert one file if it is plaintext. `keyReady` is asked once, before the
   * first conversion, so a pass over protected files never touches the keyring.
   */
  private async examine(
    candidate: Candidate,
    since: number | null,
    keyReady: () => Promise<boolean>,
  ): Promise<"skipped" | "encrypted" | "key-unavailable"> {
    let info: Stats;
    try {
      info = await lstat(candidate.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "skipped";
      throw error;
    }
    const where = this.relative(candidate.path);
    if (info.isSymbolicLink()) {
      this.problem(
        "linked-file",
        where,
        "This file is a link, so Omnesis reads it but does not encrypt it. Replace the link with the file itself to encrypt it.",
      );
      return "skipped";
    }
    if (!info.isFile()) {
      this.problem(
        "not-regular-file",
        where,
        "This is not a regular file, so it is not encrypted.",
      );
      return "skipped";
    }
    if (info.nlink !== 1) {
      this.problem(
        "hard-linked-file",
        where,
        "This file has another name elsewhere on disk, so encrypting it here would leave that copy readable. Remove the other link to let Omnesis encrypt it.",
      );
      return "skipped";
    }
    if (candidate.group.maxBytes !== null && info.size > candidate.group.maxBytes) {
      this.problem(
        "too-large",
        where,
        "This file is larger than Omnesis reads, so it is neither used nor encrypted. Shorten it to use it.",
      );
      return "skipped";
    }
    // The change time also moves when a file stops being linked elsewhere or
    // replaces a link, so a file reported earlier is looked at again once fixed.
    if (since !== null && Math.max(info.mtimeMs, info.ctimeMs) < since) return "skipped";

    const convert = () => this.convert(candidate.path, info, keyReady);
    return candidate.group.exclusive ? candidate.group.exclusive(convert) : convert();
  }

  private async convert(
    path: string,
    expected: Stats,
    keyReady: () => Promise<boolean>,
  ): Promise<"skipped" | "encrypted" | "key-unavailable"> {
    const handle = await open(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ELOOP") return null;
        throw error;
      },
    );
    if (!handle) return "skipped";
    let read: Stats;
    let text: string;
    try {
      read = await handle.stat();
      if (!sameFile(read, expected)) return "skipped";
      const head = Buffer.alloc(SECRET_FILE_ENVELOPE_PREFIX.length);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      if (head.subarray(0, bytesRead).toString("utf8") === SECRET_FILE_ENVELOPE_PREFIX)
        return "skipped";
      if (read.size > MAX_BACKGROUND_HISTORY_BYTES) {
        this.problem(
          "too-large",
          this.relative(path),
          "This history file exceeds the 8 MiB background encryption limit. It remains readable by Omnesis but is still stored unencrypted. Remove it when no longer needed; new history is encrypted when written.",
        );
        return "skipped";
      }
      const whole = Buffer.alloc(read.size);
      let offset = 0;
      while (offset < whole.length) {
        const chunk = await handle.read(whole, offset, whole.length - offset, offset);
        if (chunk.bytesRead === 0) break;
        offset += chunk.bytesRead;
      }
      text = whole.subarray(0, offset).toString("utf8");
    } finally {
      await handle.close();
    }
    if (isEncryptedSecretFile(text)) return "skipped";
    if (!(await keyReady())) return "key-unavailable";

    const disk = await statfs(this.configDir);
    const configuredFloor = this.options.minFreeDiskBytes?.() ?? 0;
    const floor = Number.isFinite(configuredFloor) ? Math.max(0, configuredFloor) : 0;
    // The original stays present until rename. Reserve the whole envelope,
    // including base64 expansion and its scope/metadata, above the live floor.
    const stagedBytes = 4 * Math.ceil(read.size / 3) + 8192;
    if (disk.bavail * disk.bsize < floor + stagedBytes) {
      this.problem(
        "insufficient-storage",
        this.relative(path),
        "This file is still unencrypted because converting it would leave too little free disk space for the gateway. Free space and restart the gateway to retry.",
      );
      return "skipped";
    }
    const serialized = await serializeSecretFileValue(path, text, this.secretOptions);
    if (!serialized.encrypted) return "key-unavailable";
    const staging = `${path}${STAGING_SUFFIX}`;
    // Flushed before it can replace the original, so a crash never leaves an
    // empty or partial file under the original's name.
    const out = await open(staging, "w", 0o600);
    try {
      await out.writeFile(serialized.value, "utf8");
      await out.sync();
    } finally {
      await out.close();
    }
    // Compare and replace with no await in between, so no write of this
    // process can land between the check and the rename.
    try {
      const current = lstatSync(path);
      if (!current.isFile() || !sameFile(current, read)) {
        unlinkSync(staging);
        return "skipped";
      }
      renameSync(staging, path);
    } catch (error) {
      await unlink(staging).catch(() => undefined);
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "skipped";
      throw error;
    }
    return "encrypted";
  }

  private problem(code: ContentProtectionProblemCode, path: string, message: string): void {
    if (this.status_.problems.length >= MAX_PROBLEMS) return;
    if (this.status_.problems.some((p) => p.code === code && p.path === path)) return;
    this.status_.problems.push({ code, path, message });
  }

  private relative(path: string): string {
    return relative(this.configDir, path).split(sep).join("/");
  }

  private async readState(): Promise<number | null> {
    try {
      const handle = await open(join(this.configDir, CONTENT_PROTECTION_STATE_FILE), "r");
      try {
        const parsed = JSON.parse(await handle.readFile({ encoding: "utf8" })) as {
          version?: unknown;
          completedAt?: unknown;
        };
        return parsed.version === STATE_VERSION && typeof parsed.completedAt === "number"
          ? parsed.completedAt
          : null;
      } finally {
        await handle.close();
      }
    } catch {
      return null;
    }
  }

  private async writeState(completedAt: number): Promise<void> {
    await atomicWriteFile(
      join(this.configDir, CONTENT_PROTECTION_STATE_FILE),
      `${JSON.stringify({ version: STATE_VERSION, completedAt })}\n`,
      { mode: 0o600 },
    );
  }
}

function sameFile(a: Stats, b: Stats): boolean {
  return a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
