// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { needsReconnecting } from "../devices/kinds.js";
import { openReconnect } from "../devices/reconnect.js";
import { copyable } from "../copyable.js";
import { sourceProblems, type SourceProblem } from "./health.js";
import {
  accountLabel,
  collectorInSentence,
  deviceInSentence,
  deviceName,
  sourceIcon,
  sourceName,
} from "./identity.js";
import { sourcePolicy } from "./policy.js";
import { SourceSetupScreen } from "./setup.js";
import { policyOf, type SourceActions } from "./actions.js";
import type { App } from "../../app/app.js";
import type { DeviceRow, SourceRow } from "../../library/library.js";

/** One thing to put right, and every source it stops. */
export interface ProblemGroup {
  readonly id: string;
  readonly problem: SourceProblem;
  /** The device to reconnect, when that is what brings its sources back. */
  readonly reconnects?: DeviceRow | undefined;
  readonly sources: readonly SourceRow[];
}

const order = ["reconnect", "access", "signIn", "failure", "expiring"];

const rank = ({ problem, reconnects }: Omit<ProblemGroup, "id">): number =>
  order.indexOf(reconnects ? "reconnect" : problem.kind);

/** What needs the owner, with the sources that one remedy brings back put together. */
export function problemGroups(app: App, sources: readonly SourceRow[]): ProblemGroup[] {
  const groups = new Map<string, Omit<ProblemGroup, "id"> & { sources: SourceRow[] }>();
  for (const source of sources) {
    const health = app.library.health.get(source.id);
    if (!health) continue;
    for (const problem of sourceProblems(source, health)) {
      const { kind, deviceId, summary, steps, signIn } = problem;
      const device = app.library.devices?.find((row) => row.id === deviceId);
      const reconnects = device && needsReconnecting(device) ? device : undefined;
      const signsIn = kind === "signIn" || kind === "expiring";
      if (
        signsIn &&
        !reconnects &&
        !sourcePolicy(source, app.library.devices ?? []).eligible.includes(deviceId)
      )
        continue;
      const cause = signsIn ? (signIn ?? source.id) : JSON.stringify([summary, steps]);
      const id = JSON.stringify(reconnects ? ["reconnect", deviceId] : [kind, deviceId, cause]);
      const group = groups.get(id);
      if (!group) groups.set(id, { problem, reconnects, sources: [source] });
      else if (!group.sources.includes(source)) group.sources.push(source);
    }
  }
  return [...groups].map(([id, group]) => ({ id, ...group })).toSorted((a, b) => rank(a) - rank(b));
}

export function signInAgain(app: App, source: SourceRow, deviceId: string): void {
  app.nav.push(new SourceSetupScreen(app, source.type, { source, deviceId, purpose: "signIn" }));
}

function groupName(app: App, sources: readonly SourceRow[]): string {
  const names = [...new Set(sources.map((source) => sourceName(app, source)))];
  if (names.length === 1) return names[0]!;
  return names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.length} sources`;
}

const LONGEST_REASON = 160;

/** Whether a device already said that it goes on by itself. */
const TRIES =
  /\b(?:keeps? trying|continues by itself|(?:tr(?:y|ies)|retr(?:y|ies)) (?:again )?(?:by itself|automatically))\b/i;

/** The reason as the card says it, unless it is a report too long to read at a glance. */
function spokenReason({ summary }: SourceProblem): string | undefined {
  const reason = summary.trim();
  if (reason.length > LONGEST_REASON || reason.includes("\n")) return undefined;
  return /[.!?…]$/.test(reason) ? reason : `${reason}.`;
}

const instructions = (app: App, { steps, program }: SourceProblem): Children => [
  steps.length > 0 &&
    ui.stack(
      { name: "source-settings-steps", gap: "tight" },
      steps.map((step, index) => ui.text({ key: index, text: `${index + 1}. ${step}` })),
    ),
  program !== undefined && copyable(app, { label: "Program to allow", text: program }),
];

export interface ProblemOptions {
  readonly actions: SourceActions;
  readonly expanded: boolean;
  readonly toggle: (open: boolean) => void;
  /** Opens the source, on a page that is not its own. */
  readonly open?: (source: SourceRow) => void;
  readonly name: string;
  readonly fixName: string;
}

/** What to do about one problem. How it went wrong stays behind the card until asked for. */
export function problemCard(app: App, group: ProblemGroup, options: ProblemOptions): UiNode {
  const { problem, sources } = group;
  const [first] = sources;
  const source = first!;
  const { deviceId, kind } = problem;
  const name = groupName(app, sources);
  const where = deviceInSentence(app, deviceId);
  const { open } = options;
  const { reconnects } = group;
  if (reconnects) {
    return ui.statusCard({
      key: group.id,
      name: options.name,
      kind: "attention",
      icon: sourceIcon(app, source),
      title: `Reconnect ${where}`,
      message: `Omnesis can’t collect ${name} there until you do.`,
      actions: ui.button({
        name: options.fixName,
        title: "Reconnect",
        style: "suggested",
        onActivate: () => openReconnect(app, reconnects),
      }),
    });
  }
  if (kind === "signIn" || kind === "expiring") {
    const account = sources.length === 1 ? accountLabel(app, source) : undefined;
    const who = account ?? name;
    // The others go on, so it says where collection stopped.
    const shared = sources.some((one) => policyOf(app, one).members.length > 1);
    return ui.statusCard({
      key: group.id,
      name: options.name,
      kind: "attention",
      icon: sourceIcon(app, source),
      title: kind === "signIn" ? `Sign in to ${name} again` : `Sign in to ${name} again soon`,
      message:
        kind === "signIn"
          ? `Omnesis can’t collect ${who}${shared ? ` on ${where}` : ""} until you do.`
          : `Omnesis still collects ${who}, and stops when the sign-in runs out.`,
      actions: ui.button({
        name: open ? `source-reauth-${source.id}-${deviceId}` : options.fixName,
        title: "Sign In Again",
        style: kind === "signIn" ? "suggested" : "normal",
        onActivate: () => signInAgain(app, source, deviceId),
      }),
    });
  }
  const access = kind === "access";
  const device = app.library.devices?.find(({ id }) => id === deviceId);
  const tries = device?.kind === "collector";
  const guides = problem.steps.length > 0;
  const reason = access ? undefined : spokenReason(problem);
  const guidance = (reason === undefined || guides) && [
    reason === undefined && ui.text({ text: problem.summary, selectable: true }),
    instructions(app, problem),
  ];
  // On the page of the source itself a remedy shows at once, and what was reported stays behind it.
  const technical =
    !open &&
    problem.technical !== undefined &&
    ui.text({
      name: "source-settings-technical",
      style: "mono",
      selectable: true,
      text: problem.technical,
    });
  // One source is its own row or page; several need a way to each.
  const links = open && sources.length > 1 && detailLinks(app, sources, open);
  const shown = access
    ? open && [ui.text({ text: problem.summary, tone: "secondary" }), instructions(app, problem)]
    : guidance;
  const retry =
    tries &&
    ui.button({
      name: options.fixName,
      title: "Try Now",
      symbol: "refresh",
      ...(access && !open ? { style: "suggested" as const } : {}),
      busy: sources.some(({ id }) => options.actions.progress(id)?.busy),
      onActivate: () => sources.forEach((row) => options.actions.sync(row)),
    });
  // In a list a card is one line until it is opened. With nothing to open, the command stays on it.
  const folds = open !== undefined && Boolean(shown);
  const details = technical || (shown || links ? [shown, links, folds && retry] : undefined);
  return ui.statusCard(
    {
      key: group.id,
      name: options.name,
      kind: access ? "attention" : "failed",
      icon: sourceIcon(app, source),
      title: access
        ? `Omnesis needs permission to read ${name}`
        : guides
          ? `${name} needs you on ${where}`
          : `${name} can’t be collected on ${where}`,
      message: access
        ? `Allow it on ${collectorInSentence(app, deviceId, source)}. Collection resumes by itself.`
        : [reason, !guides && !TRIES.test(reason ?? "") && "Omnesis keeps trying."]
            .filter(Boolean)
            .join(" ") || undefined,
      ...(details
        ? {
            detailsTitle: technical
              ? "Technical details"
              : !shown
                ? "Sources"
                : guides || access
                  ? "What to do"
                  : "Details",
            expanded: options.expanded,
            onToggle: options.toggle,
            details,
          }
        : {}),
      actions: !folds && retry,
    },
    !access && technical && guidance,
    access &&
      !open && [
        !guides && ui.text({ text: problem.summary, tone: "secondary" }),
        instructions(app, problem),
      ],
  );
}

const detailLinks = (
  app: App,
  sources: readonly SourceRow[],
  open: (source: SourceRow) => void,
): Children =>
  ui.stack(
    { direction: "horizontal", gap: "normal", wrap: true },
    sources.map((source) =>
      ui.button({
        name: `source-details-${source.id}`,
        title: `Open ${[sourceName(app, source), accountLabel(app, source)].filter(Boolean).join(" · ")}`,
        style: "link",
        onActivate: () => open(source),
      }),
    ),
  );

/** Where a source is collected, in a few words. */
export const collectedBy = (app: App, source: SourceRow, members: readonly string[]): string =>
  members.length === 0
    ? "No computer"
    : members.length === 1
      ? deviceName(app, members[0]!, source)
      : `${members.length} devices`;
