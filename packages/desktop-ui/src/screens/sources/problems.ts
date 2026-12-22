// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { copyable } from "../copyable.js";
import { sourceProblems, type SourceProblem } from "./health.js";
import { accountLabel, deviceInSentence, deviceName, sourceName } from "./identity.js";
import { SourceSetupScreen } from "./setup.js";
import type { SourceActions } from "./actions.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";

/** One thing to put right, and every source it stops. */
export interface ProblemGroup {
  readonly id: string;
  readonly problem: SourceProblem;
  readonly sources: readonly SourceRow[];
}

const order = ["access", "signIn", "failure", "expiring"];

/** What needs the owner, with the sources that one remedy brings back put together. */
export function problemGroups(app: App, sources: readonly SourceRow[]): ProblemGroup[] {
  const groups = new Map<string, { problem: SourceProblem; sources: SourceRow[] }>();
  for (const source of sources) {
    const health = app.library.health.get(source.id);
    if (!health) continue;
    for (const problem of sourceProblems(source, health)) {
      const { kind, deviceId, summary, steps, signIn } = problem;
      const signsIn = kind === "signIn" || kind === "expiring";
      const cause = signsIn ? (signIn ?? source.id) : JSON.stringify([summary, steps]);
      const id = JSON.stringify([kind, deviceId, cause]);
      const group = groups.get(id);
      if (!group) groups.set(id, { problem, sources: [source] });
      else if (!group.sources.includes(source)) group.sources.push(source);
    }
  }
  return [...groups]
    .map(([id, group]) => ({ id, ...group }))
    .toSorted((a, b) => order.indexOf(a.problem.kind) - order.indexOf(b.problem.kind));
}

export function signInAgain(app: App, source: SourceRow, deviceId: string): void {
  app.nav.push(new SourceSetupScreen(app, source.type, { source, deviceId, purpose: "signIn" }));
}

function groupName(app: App, sources: readonly SourceRow[]): string {
  const names = [...new Set(sources.map((source) => sourceName(app, source)))];
  if (names.length === 1) return names[0]!;
  return names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.length} sources`;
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
  if (kind === "signIn" || kind === "expiring") {
    const account = sources.length === 1 ? accountLabel(app, source) : undefined;
    const who = account ?? name;
    return ui.statusCard({
      key: group.id,
      name: options.name,
      kind: "attention",
      title: kind === "signIn" ? `Sign in to ${name} again` : `Sign in to ${name} again soon`,
      message:
        kind === "signIn"
          ? `Omnesis can’t collect ${who} until you do.`
          : `Omnesis still collects ${who}, and stops when the sign-in runs out.`,
      actions: ui.button({
        name: open ? `source-reauth-${source.id}-${deviceId}` : options.fixName,
        title: "Sign in again",
        style: kind === "signIn" ? "suggested" : "normal",
        onActivate: () => signInAgain(app, source, deviceId),
      }),
    });
  }
  const access = kind === "access";
  const device = app.library.devices?.find(({ id }) => id === deviceId);
  const tries = device?.kind === "collector";
  const details = access
    ? open && detailLinks(app, sources, open)
    : [
        ui.text({ text: problem.summary, selectable: true }),
        instructions(app, problem),
        open && detailLinks(app, sources, open),
      ];
  return ui.statusCard(
    {
      key: group.id,
      name: options.name,
      kind: access ? "attention" : "failed",
      title: access
        ? `Omnesis needs permission to read ${name}`
        : problem.steps.length > 0
          ? `${name} needs you on ${where}`
          : `${name} can’t be collected on ${where}`,
      message: access
        ? `Allow it on ${where}. Collection resumes by itself.`
        : problem.steps.length > 0
          ? undefined
          : "Omnesis keeps trying.",
      ...(details
        ? {
            detailsTitle: access ? "Sources" : problem.steps.length > 0 ? "What to do" : "Details",
            expanded: options.expanded,
            onToggle: options.toggle,
            details,
          }
        : {}),
      actions:
        tries &&
        ui.button({
          name: options.fixName,
          title: "Try now",
          symbol: "refresh",
          ...(access ? { style: "suggested" as const } : {}),
          busy: sources.some(({ id }) => options.actions.progress(id)?.busy),
          onActivate: () => sources.forEach((row) => options.actions.sync(row)),
        }),
    },
    access && [
      problem.steps.length === 0 && ui.text({ text: problem.summary, tone: "secondary" }),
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
