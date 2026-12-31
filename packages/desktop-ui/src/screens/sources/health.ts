// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { needsReconnecting } from "../devices/kinds.js";
import { isPlain } from "../../app/failures.js";
import type { App } from "../../app/app.js";
import type {
  HealthNotice,
  MemberHealth,
  SourceCurrency,
  SourceHealth,
} from "../../library/health.js";
import type { SourceRow } from "../../library/library.js";
import type { PictureWork } from "../../library/picture-work.js";
import type { Status } from "../../protocol/shapes.js";

const ACCESS_STATES = ["permission-degraded", "background-access-missing"];

/** How long a lost connection counts as a pause instead of a failure. */
const CONNECTION_GRACE_MS = 30 * 60_000;

const OFFLINE_CODES = [-1009, -1005, -1004, -1003, -1006, -1001];

/** Whether an error text only says that a phone or computer had no connection. */
function isInterruption(text: string): boolean {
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

/**
 * Whether an error text is the lost sign-in that an older collector reports as a plain error, with
 * a command to run. It only says that a sign-in is missing: which source and device to sign in
 * comes from the report, never from the text.
 */
const asksForSignIn = (text: string): boolean => /\bomnesis\s+sources\s+reauth(?:\s|$)/i.test(text);

/** What the library answered a device that was handing over items, without the envelope around it. */
function refusal(text: string): string | undefined {
  const [, status, body = ""] = /^Gateway error (\d{3}): ([\s\S]*)$/.exec(text) ?? [];
  if (status === undefined) return undefined;
  if (status === "507")
    return "There isn’t enough free space for new items. Collection continues by itself once there is room.";
  const reason = /"error"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(body)?.[1];
  try {
    const said: unknown = reason && JSON.parse(reason);
    if (typeof said === "string" && isPlain(said)) return said;
  } catch {
    // A body cut short has no reason to repeat.
  }
  return "Your library couldn’t take in the new items.";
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

/** The same report with the system's own words for a file replaced by ones an owner can use. */
function fileError(text: string): string | undefined {
  const match = FILE_ERROR.exec(text);
  const reason = match && FILE_REASONS[match[1]!];
  if (!reason) return undefined;
  const subject =
    text.slice(0, match.index).trim() ||
    (match[2] ? `Omnesis can’t read ${match[2]}` : "Omnesis can’t read a file or folder");
  return `${subject}: ${reason}`;
}

/** An error in words an owner can use. Some devices report the text of their network library. */
export function spokenError(text: string): string {
  const refused = refusal(text);
  if (refused !== undefined) return refused;
  const unreadable = fileError(text);
  if (unreadable !== undefined) return unreadable;
  if (asksForSignIn(text)) return "Sign in again to resume collection.";
  if (/\bomnesis\s+keyring\s+/i.test(text))
    return "Unlock the keyring on the computer collecting this source.";
  if (/\bomnesis\s+broker\s+/i.test(text))
    return "Check the account linked to this source in your broker.";
  // Other commands can be quoted, introduced by "run", or printed as a bare example.
  if (/(?:\b[Rr]un\s+|['"`‘“])omnesis\s+[a-z-]+|\bomnesis\s+(?:sources|tls|cloud)\s+/u.test(text))
    return "Check this source on the computer collecting it.";
  if (isInterruption(text)) {
    return "The device couldn’t connect. Check its network. Omnesis tries again by itself.";
  }
  return /NSURLErrorDomain Code=|java\.net\.|Failed to connect to /.test(text)
    ? "The device couldn’t complete the request. Check its connection."
    : text;
}

function needsAccess(health: MemberHealth): boolean {
  return (
    ACCESS_STATES.includes(health.state) ||
    health.remediation?.access?.status === "denied" ||
    (health.remediation?.actions?.length ?? 0) > 0 ||
    (health.notices ?? []).some(({ kind }) => ACCESS_STATES.includes(kind))
  );
}

const needsSignIn = (health: MemberHealth): boolean =>
  health.state === "needs-auth" ||
  (health.state === "error" &&
    (asksForSignIn(health.errorMessage ?? "") ||
      asksForSignIn(health.remediation?.summary ?? "") ||
      health.remediation?.steps.some(asksForSignIn) === true ||
      (health.notices ?? []).some(
        (notice) =>
          notice.kind === "needs-auth" ||
          [notice.title, notice.detail ?? "", ...(notice.steps ?? [])].some(asksForSignIn),
      )));
const signInExpires = (health: MemberHealth): boolean => health.state === "auth-expiring";

export function waitsForConnection(health: MemberHealth, now = Date.now()): boolean {
  if (health.state !== "error" || health.remediation || needsAccess(health)) return false;
  const text = health.errorMessage ?? "";
  const since = now - Date.parse(health.erroredAt ?? "");
  if (!isInterruption(text) || !(since >= 0 && since < CONNECTION_GRACE_MS)) return false;
  return !(health.notices ?? []).some(
    ({ severity, kind, detail }) => severity === "error" && (kind !== "error" || detail !== text),
  );
}

const RETRYING: HealthNotice = {
  kind: "error",
  severity: "info",
  title: "Waiting for a connection",
  detail: "The device couldn’t connect. Sync will retry automatically.",
};

/** What a device says about its collection. A library that sends no notices may still report a wait. */
export function spokenNotices(health: MemberHealth): readonly HealthNotice[] {
  const waits = waitsForConnection(health);
  if (!health.notices) return waits ? [RETRYING] : [];
  return health.notices.map((notice) =>
    waits && notice.kind === "error" && notice.detail === health.errorMessage
      ? RETRYING
      : {
          ...notice,
          title: spokenError(notice.title),
          detail: notice.detail && spokenError(notice.detail),
          steps: notice.steps?.map(spokenError),
        },
  );
}

const failed = (health: MemberHealth): boolean =>
  health.state === "stale" || (health.state === "error" && !waitsForConnection(health));

/**
 * The report that says what is wrong. A new attempt does not mean that a problem is over, so what
 * was wrong still stands until the attempt ends or brings something in. An attempt needs a sign-in
 * to start, so a lost one is over by then.
 */
function standing(health: MemberHealth): MemberHealth {
  const { before } = health;
  if (health.state !== "syncing" || !before || needsAccess(health) || needsSignIn(before)) {
    return health;
  }
  return before.state === "error" && (health.progress?.processed ?? 0) > 0 ? health : before;
}

/** The report for each device that collects a source. */
export const reports = (health: SourceHealth): readonly MemberHealth[] =>
  health.members?.length ? health.members : [health];

/** From 0 to 1, when the end is known. */
export function progressFraction(health: MemberHealth): number | undefined {
  const { total, processed, percentComplete } = health.progress ?? {};
  if (total && processed != null && processed >= 0 && processed <= total) return processed / total;
  if (percentComplete != null && percentComplete >= 0 && percentComplete <= 100) {
    return percentComplete / 100;
  }
  return undefined;
}

/**
 * What the pass is doing, in the source's own words. A phone may write them as
 * the message or the phase; a collector's phase is a code such as "bootstrap".
 */
function progressStage({ message, phase }: NonNullable<MemberHealth["progress"]>) {
  return message?.trim() || phase?.trim().match(/^\p{Lu}.*$/su)?.[0];
}

export function progressLabel(app: App, health: MemberHealth): string {
  const { total, processed } = health.progress ?? {};
  const fraction = progressFraction(health);
  const stage = progressStage(health.progress ?? {});
  const count =
    total && processed != null && processed <= total
      ? `${app.formats.number(processed)} of ${app.formats.number(total)}`
      : fraction !== undefined
        ? app.formats.number(fraction, { style: "percent", maximumFractionDigits: 0 })
        : processed
          ? `${app.formats.number(processed)} so far`
          : undefined;
  return [stage, count].filter(Boolean).join(" · ") || "Starting…";
}

const MAY_BE_BEHIND: Status = { kind: "attention", label: "May be behind" };

/** Dates closer together than this read as the same moment. */
const SAME_MOMENT_MS = 60_000;

/**
 * How current a source, or one device's part of it, is: its dates, strongest claim first, then a
 * sentence where the dates alone would claim too much or say nothing.
 */
export function currencyFacts(
  app: App,
  { standard, checkedThrough, vouchedThrough, setAside }: SourceCurrency,
): { readonly dates: readonly string[]; readonly note?: string } {
  if (standard === "clock") {
    return { dates: [], note: "The version of Omnesis on this device doesn’t report this yet." };
  }
  const vouched = standard === "vouched" ? vouchedThrough : undefined;
  const dates: string[] = [];
  if (vouched) dates.push(`Everything through ${app.formats.dateTime(vouched)}`);
  if (
    checkedThrough &&
    (!vouched || Date.parse(checkedThrough) - Date.parse(vouched) >= SAME_MOMENT_MS)
  ) {
    dates.push(`Last looked ${app.formats.dateTime(checkedThrough)}`);
  }
  if (setAside) return { dates, note: "Omnesis is not waiting for this device." };
  if (dates.length === 0) return { dates, note: "No read has finished yet." };
  if (standard === "read") {
    return {
      dates,
      note: "Omnesis can look at this source, but it can’t prove that nothing is missing.",
    };
  }
  return vouched
    ? { dates }
    : { dates, note: "No read has confirmed yet that everything arrived." };
}

/** One state for a source, or nothing while it is not known. */
export function sourceStatus(
  app: App,
  source: SourceRow,
  historical: boolean,
  health: SourceHealth | undefined,
): Status | undefined {
  if (historical) return { kind: "off", label: "History only" };
  if (!source.enabled) return { kind: "paused", label: "Paused" };
  if (!health) return undefined;
  const all = reports(health);
  const lost = app.library.devices?.filter(needsReconnecting) ?? [];
  if (lost.some(({ id }) => all.some(({ deviceId }) => deviceId === id))) {
    return { kind: "attention", label: "Needs reconnecting" };
  }
  const problems = all.map(problemKind);
  if (problems.includes("access")) return { kind: "attention", label: "Needs permission" };
  if (problems.includes("signIn")) return { kind: "attention", label: "Sign in again" };
  if (problems.includes("failure")) return { kind: "failed", label: "Needs attention" };
  if (all.some(({ state }) => state === "syncing")) {
    return { kind: "working", label: "Collecting" };
  }
  if (problems.includes("expiring")) return { kind: "attention", label: "Sign in soon" };
  if (all.some((report) => waitsForConnection(report)) || health.state === "rate-limited") {
    return { kind: "working", label: "Retrying soon" };
  }
  switch (health.state) {
    case "synced":
    case "completed":
      if (health.currency?.stopped) return MAY_BE_BEHIND;
      return { kind: "ready", label: "Up to date" };
    case "idle":
      if (health.currency?.stopped) return MAY_BE_BEHIND;
      // Items arrive when an app sends them, so there is no first collection to wait for.
      return source.pushBased === true
        ? { kind: "ready", label: "Automatic" }
        : { kind: "working", label: "Starts soon" };
    case "unavailable":
      return { kind: "off", label: "Computer offline" };
    case "paused":
      return { kind: "paused", label: "Paused" };
    default:
      return undefined;
  }
}

/**
 * The state to show beside a source: what the owner just asked for, unless something is wrong, which
 * a request that was only accepted does not change. Nothing while no state is known.
 */
export function shownStatus(
  known: Status | undefined,
  progress?: { readonly label: string; readonly busy: boolean },
): Status | undefined {
  if (progress?.busy) return { kind: "working", label: progress.label };
  const needsOwner = known?.kind === "attention" || known?.kind === "failed";
  if (progress && !needsOwner && progress.label !== known?.label) {
    return { kind: "working", label: progress.label };
  }
  return known;
}

/**
 * One state for every source together, as far as each has reported. With all of them up to date,
 * the work on their pictures that is still under way.
 */
export function overallStatus(
  sources: readonly (Status | undefined)[],
  reachable: boolean,
  pictures?: PictureWork,
): Status {
  if (!reachable) return { kind: "off", label: "Last known status" };
  const known = sources.filter((status) => status !== undefined);
  const needing = known.filter(({ kind }) => kind === "attention" || kind === "failed").length;
  if (needing > 0) {
    return {
      kind: "attention",
      label: needing === 1 ? "1 source needs you" : `${needing} sources need you`,
    };
  }
  const working = known.find(({ kind }) => kind === "working");
  if (working) return working;
  const [first] = known;
  if (!first || known.length < sources.length) return { kind: "off", label: "Waiting for updates" };
  if (known.every(({ kind }) => kind === "ready")) {
    if (!pictures) return { kind: "ready", label: "All up to date" };
    const doing = pictures.kind === "reading" ? "Reading pictures" : "Describing pictures";
    return { kind: "working", label: `${doing} ${pictures.percent}%` };
  }
  return known.every(({ label }) => label === first.label)
    ? first
    : { kind: "off", label: "Some sources aren’t collecting" };
}

export interface SourceProblem {
  readonly kind: "access" | "signIn" | "failure" | "expiring";
  readonly deviceId: string;
  /** What is wrong, in one sentence. */
  readonly summary: string;
  /** What the device reported, when the summary is a remedy that may not work. */
  readonly technical: string | undefined;
  readonly steps: readonly string[];
  /** The program to allow, for a system that asks which one. */
  readonly program: string | undefined;
  /** What signs in, when several sources share one sign-in. */
  readonly signIn: string | undefined;
}

function steps(health: MemberHealth, notice: HealthNotice | undefined): string[] {
  const list = (health.remediation?.steps.length ? health.remediation.steps : (notice?.steps ?? []))
    // The card says by itself that Omnesis goes on trying; a step is something to do.
    .filter((step) => !/^It is retried on the next sync\.?$/i.test(step))
    .map(spokenError);
  return health.remediation?.restartRequired
    ? [...list, "Then restart Omnesis on that computer."]
    : list;
}

export function problemKind(health: MemberHealth): SourceProblem["kind"] | undefined {
  const report = standing(health);
  if (needsAccess(report)) return "access";
  if (needsSignIn(report)) return "signIn";
  if (failed(report)) return "failure";
  return signInExpires(report) ? "expiring" : undefined;
}

/** Whether a source stopped until its owner does something. */
export function needsAttention(health: MemberHealth): boolean {
  const kind = problemKind(health);
  return kind !== undefined && kind !== "expiring";
}

function technicalText({ remediation, notices, errorMessage }: MemberHealth): string | undefined {
  if (!remediation) return undefined;
  const notice = notices?.find(({ severity }) => severity === "error");
  // The library's own notice repeats the remedy as its title.
  const other = notice?.title === remediation.summary ? undefined : notice?.title;
  const text = notice?.detail ?? other ?? errorMessage;
  return text && text !== remediation.summary ? spokenError(text) : undefined;
}

/** What stops a source, for each device where it does. */
export function sourceProblems(source: SourceRow, health: SourceHealth): SourceProblem[] {
  if (!source.enabled) return [];
  const all = reports(health);
  return all.flatMap((member): SourceProblem[] => {
    const kind = problemKind(member);
    if (!kind) return [];
    const report = standing(member);
    const signsIn = kind === "signIn" || kind === "expiring";
    const members = source.members ?? [source.deviceId];
    const deviceId = report.deviceId ?? (signsIn ? members[0] : source.deviceId);
    if (
      !deviceId ||
      (signsIn &&
        (report.sourceId !== source.id ||
          (!report.deviceId && (all.length !== 1 || members.length !== 1))))
    )
      return [];
    const notice =
      report.notices?.find(({ severity }) => severity === "error") ?? report.notices?.[0];
    return [
      {
        kind,
        deviceId,
        summary: spokenError(
          report.remediation?.summary ??
            notice?.detail ??
            notice?.title ??
            report.errorMessage ??
            "Omnesis couldn’t collect it the last time it tried.",
        ),
        technical: technicalText(report),
        steps: steps(report, notice),
        program: report.remediation?.executable ?? undefined,
        signIn: report.providerId ?? undefined,
      },
    ];
  });
}

export interface AccessIssue {
  readonly source: SourceRow;
  readonly deviceId: string;
  readonly message: string;
}

/** The sources that Omnesis has no permission to read. */
export function accessIssues(app: App): AccessIssue[] {
  const { sources = [], health } = app.library;
  return sources.flatMap((source) => {
    const known = health.get(source.id);
    return (known ? sourceProblems(source, known) : [])
      .filter(({ kind }) => kind === "access")
      .map(({ deviceId, summary }) => ({ source, deviceId, message: summary }));
  });
}
