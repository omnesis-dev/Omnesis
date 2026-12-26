// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { usesLibraryOnly } from "../../app/lifecycle.js";
import { CountsMonitor } from "../../library/health.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { kindIcon, suggestedAgents } from "../assistants/agents.js";
import { connectPhone, openCollecting } from "../links.js";
import { SourceActions, policyOf } from "./actions.js";
import { AddSourceScreen, choiceTile, findingSources, TILE_WIDTH } from "./add.js";
import { firstChoices } from "./choices.js";
import { Connections } from "./connections.js";
import { overallStatus, progressLabel, reports, sourceStatus } from "./health.js";
import { accountLabel, amount, deviceName, sourceIcon, sourceName } from "./identity.js";
import { chooseInMenu, sourceMenu } from "./menu.js";
import { collectedBy, problemCard, problemGroups } from "./problems.js";
import { RecentItemsScreen } from "./recent.js";
import { SourceSetupScreen } from "./setup.js";
import { SourceScreen } from "./source.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";
import type { Column, DataRow, Status, TextTone } from "../../protocol/shapes.js";

const HEALTH_MS = 5_000;

const statusTones: { readonly [K in Status["kind"]]: TextTone } = {
  ready: "success",
  working: "accent",
  info: "secondary",
  attention: "warning",
  failed: "danger",
  paused: "secondary",
  off: "secondary",
};

const columns: Column[] = [
  { id: "source", title: "Source", weight: 3, priority: 0 },
  { id: "state", title: "State", weight: 2, priority: 0 },
  { id: "items", title: "Items", align: "end", weight: 1, priority: 1 },
  { id: "indexed", title: "Searchable", align: "end", weight: 1, priority: 4 },
  { id: "collected", title: "Last collected", weight: 1, priority: 2 },
  { id: "newest", title: "Newest item", weight: 1, priority: 5 },
  { id: "computer", title: "Collected by", weight: 1, priority: 3 },
];

/** Every source: what needs the owner first, then all of them in an order that never jumps. */
export class SourcesScreen extends Screen {
  readonly #app: App;
  readonly #actions: SourceActions;
  readonly #counts: CountsMonitor;
  readonly #connections: Connections;
  readonly #expanded = new Set<string>();

  constructor(app: App) {
    super();
    this.#app = app;
    this.#actions = this.adopt(new SourceActions(app));
    this.#counts = this.adopt(new CountsMonitor(app.library.api));
    this.#connections = this.adopt(new Connections(app));
    this.every(HEALTH_MS, () => app.library.health.refresh());
  }

  render(): UiNode {
    const { library } = this.#app;
    const any = (library.sources?.length ?? 0) + library.removing.length > 0;
    return ui.page(
      {
        name: "sources",
        title: "Sources",
        width: "wide",
        actions:
          any &&
          !this.#uses &&
          ui.button({
            name: "add-source",
            title: "Add a source",
            symbol: "add",
            style: "suggested",
            onActivate: () => this.#add(),
          }),
      },
      this.#uses && this.#usingOnly(),
      any
        ? this.#list()
        : library.sources === undefined
          ? (this.#unreachable(library.failure !== undefined) ??
            ui.skeleton({ shape: "rows", count: 5 }))
          : !this.#uses && this.#empty(),
    );
  }

  /** This computer adds nothing to a library that is kept elsewhere. */
  get #uses(): boolean {
    const { state } = this.#app.session;
    return state !== undefined && usesLibraryOnly(state);
  }

  #add(): void {
    this.#app.nav.push(new AddSourceScreen(this.#app));
  }

  #usingOnly(): UiNode {
    const { words, library } = this.#app;
    return ui.statusCard({
      name: "sources-uses-library-only",
      kind: "off",
      title: `${words.ThisComputer} only uses your library`,
      message: library.sources?.length
        ? `Your other computers collect these sources. ${words.ThisComputer} adds nothing of its own.`
        : "Sources are added on the computers that collect for your library.",
      actions: ui.button({
        name: "sources-start-collecting",
        title: `Collect from ${words.thisComputer}`,
        onActivate: () => openCollecting(this.#app),
      }),
    });
  }

  #unreachable(failed: boolean): UiNode | undefined {
    return failed
      ? ui.statusCard({
          name: "sources-unreachable",
          kind: "off",
          title: "Can’t reach your library right now",
          message: "Omnesis keeps trying and updates this page when it’s back.",
        })
      : undefined;
  }

  #empty(): Children {
    const app = this.#app;
    const { items, waiting } = app.library.descriptors;
    const first = firstChoices(items ?? []);
    return [
      ui.empty(
        {
          symbol: "source",
          title: "Bring your information together",
          message:
            "Connect your mail, messages, notes and files. Your originals stay where they are.",
        },
        ui.button({
          name: "add-source-empty",
          title: "Add a source",
          style: "suggested",
          onActivate: () => this.#add(),
        }),
      ),
      items === undefined
        ? ui.skeleton({ shape: "tiles", count: 8 })
        : waiting
          ? findingSources("sources-finding")
          : first.length > 0 &&
            ui.group(
              { title: "Pick one to start" },
              ui.grid(
                { minTileWidth: TILE_WIDTH },
                first.map((choice) => choiceTile(app, choice, `sources-start-${choice.id}`)),
              ),
            ),
      this.#more(),
    ];
  }

  #list(): Children {
    const app = this.#app;
    const { library } = app;
    const actions = this.#actions;
    const sources = (library.sources ?? []).toSorted((a, b) => this.#sortKey(a, b));
    const reachable = library.failure === undefined && !library.health.failed;
    return [
      sources.length > 0 && this.#summary(sources, reachable),
      this.#unreachable(!reachable),
      actions.failures.map(({ id, title, message }) =>
        ui.statusCard({
          key: `failure-${id}`,
          name: `source-failure-${id}`,
          kind: "failed",
          title,
          message,
          actions: ui.button({
            name: `source-failure-retry-${id}`,
            title: "Try again",
            onActivate: () => actions.retry(id),
          }),
          onClose: () => actions.dismiss(id),
        }),
      ),
      !this.#uses &&
        problemGroups(app, sources).map((group) => {
          const { deviceId } = group.problem;
          const { id } = group.sources[0]!;
          return problemCard(app, group, {
            actions,
            name: `source-problem-${id}-${deviceId}`,
            fixName: `source-fix-${id}-${deviceId}`,
            expanded: this.#expanded.has(group.id),
            toggle: (open) => {
              if (open) this.#expanded.add(group.id);
              else this.#expanded.delete(group.id);
              this.changed();
            },
            open: (source) => this.#open(source.id),
          });
        }),
      sources.length > 0 &&
        ui.table({
          name: "sources-table",
          label: "Sources",
          columns,
          rows: sources.map((source) => this.#row(source)),
          onActivate: (id) => this.#open(id),
          onMenu: ({ row, choice }) => {
            const source = library.sources?.find(({ id }) => id === row);
            if (source) chooseInMenu(app, actions, source, choice);
          },
        }),
      library.removing.length > 0 &&
        ui.group(
          { title: "Being removed" },
          library.removing.map((removal) =>
            ui.row({
              key: removal.id,
              title: sourceName(app, removal),
              subtitle: "Deleting what Omnesis collected. Your originals stay where they are.",
              icon: sourceIcon(app, removal),
              status: { kind: "working", label: "Removing" },
            }),
          ),
        ),
      this.#more(),
    ];
  }

  #open(id: string): void {
    const app = this.#app;
    const source = app.library.sources?.find((row) => row.id === id);
    if (this.#uses && source) app.nav.push(new RecentItemsScreen(app, source));
    else app.nav.push(new SourceScreen(app, id));
  }

  #sortKey(a: SourceRow, b: SourceRow): number {
    const key = (source: SourceRow): string =>
      `${sourceName(this.#app, source)} ${accountLabel(this.#app, source) ?? ""}`;
    return key(a).localeCompare(key(b)) || a.id.localeCompare(b.id);
  }

  #items(source: SourceRow): number | undefined {
    const kind = this.#app.library.descriptors.get(source.type);
    return this.#counts.items(source, kind?.primaryCount);
  }

  #status(source: SourceRow): Status | undefined {
    const { health } = this.#app.library;
    const { historical } = policyOf(this.#app, source);
    return sourceStatus(this.#app, source, historical, health.get(source.id));
  }

  #summary(sources: readonly SourceRow[], reachable: boolean): UiNode {
    const app = this.#app;
    const { documents } = this.#counts;
    const { kind, label } = overallStatus(
      sources.map((source) => this.#status(source)),
      reachable,
    );
    return ui.stack(
      { direction: "horizontal", gap: "normal", align: "center", wrap: true },
      ui.badge({ name: "sources-status", text: label ?? "", tone: statusTones[kind] }),
      ui.text({
        name: "sources-summary",
        tone: "secondary",
        text: [
          amount(app, sources.length, "sources"),
          ...(documents ? [amount(app, documents, "documents")] : []),
        ].join(" · "),
      }),
    );
  }

  #row(source: SourceRow): DataRow {
    const app = this.#app;
    const { library, formats } = app;
    const health = library.health.get(source.id);
    const policy = policyOf(app, source);
    const progress = this.#actions.progress(source.id);
    const count = this.#items(source);
    const indexed = this.#counts.indexed(source.id);
    const collected = health?.lastSyncAt ?? source.lastSyncedAt;
    const newest = this.#counts.latest(source.id);
    const members = health ? reports(health) : [];
    const under =
      source.enabled && !policy.historical
        ? members
            .filter(({ state }) => state === "syncing")
            .map((report) => {
              const label = progressLabel(app, report);
              return members.length > 1 && report.deviceId
                ? `${deviceName(app, report.deviceId, source)} · ${label}`
                : label;
            })
        : [];
    const none = { text: "—", tone: "tertiary" as const };
    return {
      id: source.id,
      busy: progress?.busy === true,
      menu: this.#uses
        ? [{ id: "recent", title: "Recent items", symbol: "clock" }]
        : sourceMenu(app, source).map((item) =>
            progress?.busy && item.id !== "recent" ? { ...item, disabled: true } : item,
          ),
      cells: [
        {
          text: sourceName(app, source),
          detail: accountLabel(app, source),
          icon: sourceIcon(app, source),
        },
        {
          status: progress
            ? { kind: progress.busy ? "working" : "ready", label: progress.label }
            : this.#status(source),
          detail: under.length > 0 ? under.join("\n") : undefined,
        },
        count === undefined
          ? none
          : {
              text: formats.number(count),
              tooltip: amount(
                app,
                count,
                health?.unitName ?? library.descriptors.get(source.type)?.unitName,
              ),
            },
        indexed === undefined
          ? none
          : { text: formats.number(indexed / 100, { style: "percent" }) },
        collected ? { text: formats.relative(collected), tone: "secondary" } : none,
        newest ? { text: formats.relative(newest), tone: "secondary" } : none,
        { text: collectedBy(app, source, policy.members), tone: "secondary" },
      ],
    };
  }

  /** The assistants people connect most, once their logos are here. */
  #assistantLogos(): UiNode | undefined {
    const logos = suggestedAgents
      .map((kind) => kindIcon(this.#app, kind))
      .filter(({ asset }) => asset !== undefined);
    if (logos.length === 0) return undefined;
    return ui.stack(
      { key: "assistant-logos", direction: "horizontal", gap: "tight", align: "center" },
      logos.map((icon) => ui.icon({ key: icon.asset, icon, size: 16 })),
    );
  }

  #more(): Children {
    const app = this.#app;
    const { browser, offersPhone, offersAssistant } = this.#connections;
    // A computer that only uses the library leaves what it collects to the others.
    if (this.#uses || (!offersPhone && !browser && !offersAssistant)) return null;
    return ui.group(
      { title: "More connections" },
      ui.grid(
        { minTileWidth: 220 },
        offersPhone &&
          ui.tile({
            name: "sources-phone",
            title: "Connect your phone",
            detail: "Add your health data, photos and notes from your phone.",
            icon: { symbol: "phone", badge: true },
            onActivate: () => connectPhone(app),
          }),
        browser &&
          ui.tile({
            name: "sources-browser-extension",
            title: "Browser extension",
            detail: "Keep the web pages you read so you can find them again.",
            icon: sourceIcon(app, { type: browser.id, accountId: "" }),
            onActivate: () => app.nav.push(new SourceSetupScreen(app, browser.id)),
          }),
        offersAssistant &&
          ui.tile(
            {
              name: "sources-assistant",
              title: "Connect an assistant",
              detail: "Let Claude, ChatGPT and others ask Omnesis.",
              icon: { symbol: "assistants", badge: true },
              onActivate: () => app.show("assistants"),
            },
            this.#assistantLogos(),
          ),
      ),
    );
  }
}
