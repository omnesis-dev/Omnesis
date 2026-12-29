// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Builtins only: this answers for an engine whose own modules or folder can't be opened.
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { DesktopLibraryFolderError, type DesktopFolderProblem } from "./generation.js";
import type { Readable, Writable } from "node:stream";

const MISSING = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]);
const FORBIDDEN = new Set(["EACCES", "EPERM"]);

/** Why the engine can't start. Undefined when there is nothing the owner could do about it. */
export function desktopStartRefusal(error: unknown): DesktopFolderProblem | undefined {
  if (error instanceof DesktopLibraryFolderError) return error.state;
  if (!(error instanceof Error) || !("code" in error)) return undefined;
  const { code, path } = error as NodeJS.ErrnoException;
  if (MISSING.has(code!))
    return {
      message:
        "Some of the files Omnesis needs are missing. Install Omnesis again. Your library stays where it is.",
    };
  if (FORBIDDEN.has(code!) && path !== undefined)
    return {
      message:
        "Omnesis is not allowed to open its own folder. Check the folder's permissions, then try again.",
      folder: dirname(path),
    };
  return undefined;
}

/**
 * Answers the application in place of the engine: every question about its state gets the reason,
 * until `recovered` finds that the engine could start. The process ends then, and the application
 * starts another.
 */
export async function answerDesktopStartRefusal(
  refusal: DesktopFolderProblem,
  options: { input: Readable; output: Writable; recovered: () => boolean | Promise<boolean> },
): Promise<void> {
  const { input, output, recovered } = options;
  const lines = createInterface({ input, crlfDelay: Infinity });
  let first = true;
  for await (const line of lines) {
    let request: { id?: unknown; command?: unknown };
    try {
      request = JSON.parse(line) as typeof request;
    } catch {
      continue;
    }
    if (typeof request.id !== "string") continue;
    if (!first && (await recovered())) break;
    first = false;
    const answer =
      request.command === "status"
        ? { ok: true, result: { phase: "error", ...refusal } }
        : { ok: false, error: { code: "START_REFUSED", message: refusal.message } };
    output.write(`${JSON.stringify({ version: 1, id: request.id, ...answer })}\n`);
  }
}
