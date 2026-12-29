// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";
import { isAbort, LibraryRefusal, type LibraryApi } from "./api.js";
import { withPasskey, type PasskeyPrompt } from "./step-up.js";
import { TarCompletion } from "./tar-completion.js";

const ARCHIVE = "application/x-tar";
const MIN_BYTES = 1024;
const PROGRESS_MS = 200;
const ANSWER_MS = 70_000;
/** The library decrypts a whole export before a readable copy starts to arrive. */
const READABLE_ANSWER_MS = 6 * 60 * 60_000;

/** A backup or an export the library keeps. */
export interface Artifact {
  readonly id: string;
  readonly kind: string;
}

export interface ArtifactDownload {
  readonly destination: string;
  /** Readable files in place of the encrypted copy. The owner agreed to it. Exports only. */
  readonly readable?: boolean;
  /** Asks for the owner's passkey when the library wants it for a readable copy. */
  readonly prompt?: PasskeyPrompt;
  readonly signal?: AbortSignal;
  /** The bytes received so far, a few times a second. */
  readonly onProgress?: (bytes: number) => void;
}

export const artifactFileName = ({ kind, id }: Artifact): string =>
  `Omnesis-${kind.replace(/[^\w-]/g, "")}-${id.slice(0, 12)}.tar`;

/**
 * Saves a copy that only the owner of the file can read. It takes its place in one step once it
 * is complete, so a cancelled or damaged download leaves nothing behind. Returns its size.
 */
export async function downloadArtifact(
  api: LibraryApi,
  artifact: Artifact,
  { destination, readable = false, prompt, signal, onProgress }: ArtifactDownload,
): Promise<number> {
  if (!/^[0-9a-f]{64}$/.test(artifact.id)) {
    throw new Error("Refresh the backup list before saving this item.");
  }
  if (readable && artifact.kind !== "export") {
    throw new Error("Readable downloads are available for data exports only.");
  }
  const answer = await request(api, artifact.id, readable, prompt, signal);
  const partial = `${destination}.${randomUUID()}.partial`;
  const file = await open(partial, "wx", 0o600).catch((error: unknown) => {
    // An answer left open keeps the library from serving another copy.
    answer.destroy();
    throw error;
  });
  try {
    const archive = new TarCompletion();
    let received = 0;
    let reported = Date.now();
    for await (const chunk of answer as AsyncIterable<Buffer>) {
      archive.append(chunk);
      await file.writeFile(chunk);
      received += chunk.length;
      if (Date.now() - reported < PROGRESS_MS) continue;
      reported = Date.now();
      onProgress?.(received);
    }
    const expected = answer.headers["content-length"];
    if (received < MIN_BYTES || (expected !== undefined && Number(expected) !== received)) {
      throw new Error("The download was incomplete. No backup was saved.");
    }
    archive.finish();
    signal?.throwIfAborted();
    await file.sync();
    await file.close();
    await rename(partial, destination);
    onProgress?.(received);
    return received;
  } catch (error) {
    answer.destroy();
    await file.close().catch(() => undefined);
    await unlink(partial).catch(() => undefined);
    throw error;
  }
}

async function request(
  api: LibraryApi,
  id: string,
  readable: boolean,
  prompt: PasskeyPrompt | undefined,
  signal: AbortSignal | undefined,
) {
  const refused = "The library refused this download. Refresh the list and try again.";
  const options = {
    ...(signal ? { signal } : {}),
    timeoutMs: readable ? READABLE_ANSWER_MS : ANSWER_MS,
  };
  const change = {
    method: "POST",
    path: `/admin/artifacts/${id}/readable-download`,
    body: { acknowledgeUnencryptedCopy: true },
  };
  const openReadable = (headers: Readonly<Record<string, string>> = {}) =>
    api.open(change.method, change.path, ARCHIVE, { ...options, body: change.body, headers });
  let answer;
  try {
    answer = await (readable
      ? prompt
        ? withPasskey(api, change, prompt, openReadable)
        : openReadable()
      : api.open("GET", `/admin/artifacts/${id}/download`, ARCHIVE, options));
  } catch (error) {
    if (isAbort(error) || !(error instanceof LibraryRefusal)) throw error;
    if (!readable || error.status !== 400) throw new Error(refused, { cause: error });
    throw new Error(
      "Create a new export before saving readable JSON or CSV files. You can still save the stored encrypted copy.",
      { cause: error },
    );
  }
  if (answer.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() === ARCHIVE) {
    return answer;
  }
  answer.destroy();
  throw new Error(refused);
}
