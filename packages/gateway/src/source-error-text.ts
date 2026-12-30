// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a device reports when a file, the gateway or the network stopped a
 * sync, in words its owner can use.
 *
 * The desktop apps turn the same reports into the same sentences for gateways
 * that send only the raw text (`packages/desktop-ui/src/screens/sources/health.ts`,
 * `SourceErrorText.swift`), and the Mac app shows a notice's title and detail
 * once when both come out equal, so the wording here matches theirs exactly.
 */
export function plainSourceError(text: string): string | undefined {
  return refusal(text) ?? fileError(text) ?? connectionError(text);
}

/** What the gateway answered a device that was handing over items, without the envelope around it. */
function refusal(text: string): string | undefined {
  const [, status, body = ""] = /^Gateway error (\d{3}): ([\s\S]*)$/.exec(text) ?? [];
  if (status === undefined) return undefined;
  if (status === "507") {
    return "There isn’t enough free space for new items. Collection continues by itself once there is room.";
  }
  const reason = /"error"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(body)?.[1];
  try {
    const said: unknown = reason && JSON.parse(reason);
    if (typeof said === "string" && isPlain(said)) return said;
  } catch {
    // A body cut short has no reason to repeat.
  }
  return "Your library couldn’t take in the new items.";
}

const TECHNICAL = [
  "://",
  "/home/",
  "/tmp/",
  ":\\",
  "{",
  "}",
  "[",
  "]",
  "=",
  "`",
  "0x",
  "errno",
  "ECONN",
  "ENOENT",
  "EACCES",
  "exit code",
  "status code",
  "stack trace",
  ".js",
  ".ts",
  "undefined",
  "null",
  "Exception",
];

/** One short sentence written for people, with no codes, paths or programmer punctuation. */
function isPlain(text: string): boolean {
  const sentence = text.trim();
  return (
    sentence.length >= 8 &&
    sentence.length <= 200 &&
    /^\p{Lu}[^\n]*[.…!?]$/u.test(sentence) &&
    !TECHNICAL.some((mark) => sentence.includes(mark)) &&
    !/\(-?\d+\)|error -?\d+|\d{3,}/i.test(sentence)
  );
}

/** What a system error says about a file or folder, after the name of what could not be read. */
const FILE_REASONS: Readonly<Record<string, string>> = {
  ENOENT: "it isn’t there any more. It may have been moved, or its disk disconnected.",
  ENOTDIR: "it isn’t a folder.",
  EACCES: "its permissions don’t allow it.",
  EPERM: "its permissions don’t allow it.",
  EIO: "its disk doesn’t answer.",
  ENOTCONN: "its disk doesn’t answer.",
  EHOSTDOWN: "its disk doesn’t answer.",
  ESTALE: "its disk doesn’t answer.",
  EBUSY: "another program is using it.",
  EMFILE: "too many files are open on its computer.",
  ENOSPC: "its computer has no space left.",
};
const FILE_ERROR = /(?:^|: )(E[A-Z]+): [^:]+?, [a-z]+(?: '([^']*)'(?: -> '[^']*')?)?$/;

/** The report with the system's own words for a file replaced by ones an owner can use. */
function fileError(text: string): string | undefined {
  const match = FILE_ERROR.exec(text);
  const reason = match && FILE_REASONS[match[1]!];
  if (!reason) return undefined;
  const subject =
    text.slice(0, match.index).trim() ||
    (match[2] ? `Omnesis can’t read ${match[2]}` : "Omnesis can’t read a file or folder");
  return `${subject}: ${reason}`;
}

/** The `NSURLErrorDomain` codes of a device with no connection. */
const OFFLINE_CODES = [-1009, -1005, -1004, -1003, -1006, -1001];

/** Whether the whole report only says that a phone or computer had no connection. */
function isOffline(text: string): boolean {
  const code = /^(?:Error Domain=)?NSURLErrorDomain Code=(-?\d+)/.exec(text)?.[1];
  if (code !== undefined) return OFFLINE_CODES.includes(Number(code));
  return (
    /^java\.net\.(?:ConnectException|UnknownHostException): /.test(text) ||
    /^Failed to connect to [^\s/]*\/[^\s/]+:\d+$/.test(text) ||
    /(?:^|: )(?:fetch failed|getaddrinfo (?:ENOTFOUND|EAI_AGAIN)(?: \S+)?|connect E(?:NET|HOST)UNREACH(?: \S+)*)$/.test(
      text,
    )
  );
}

function connectionError(text: string): string | undefined {
  if (isOffline(text)) {
    return "The device couldn’t connect. Check its network. Omnesis tries again by itself.";
  }
  return /NSURLErrorDomain Code=|java\.net\.|Failed to connect to /.test(text)
    ? "The device couldn’t complete the request. Check its connection."
    : undefined;
}
