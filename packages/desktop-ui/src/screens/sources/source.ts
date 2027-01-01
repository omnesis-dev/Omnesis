// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import {
  CountsMonitor,
  type HealthNotice,
  type MemberHealth,
  type SourceCurrency,
  type SourceHealth,
} from "../../library/health.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { isPhone, needsReconnecting } from "../devices/kinds.js";
import { openReconnect } from "../devices/reconnect.js";
import { policyOf, SourceActions, type WaitingDecision } from "./actions.js";
import { nextSetup, nextSetupTitles } from "./choices.js";
import {
  currencyFacts,
  problemKind,
  progressFraction,
  progressLabel,
  reports,
  shownStatus,
  sourceStatus,
  spokenNotices,
} from "./health.js";
import {
  accountLabel,
  collectorInSentence,
  deviceInSentence,
  deviceName,
  hereOrThere,
  sourceIcon,
  sourceName,
} from "./identity.js";
import { chooseInMenu, joinSource } from "./menu.js";
import { collectedBy, problemCard, problemGroups } from "./problems.js";
import { contentReadings } from "./reading.js";
import { RecentItems } from "./recent.js";
import { SettingsEditor } from "./settings.js";
import { SourceSetupScreen } from "./setup.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";
import type { SourcePolicy } from "./policy.js";
import type { MenuItem, Status, SymbolName } from "../../protocol/shapes.js";

const HEALTH_MS = 5_000;

const noticeKinds: Readonly<Record<string, Status["kind"]>> = {
  error: "failed",
  warning: "attention",
};

const waitingTitles: Readonly<Record<WaitingDecision, string>> = {
  "keep-waiting": "Keep Waiting",
  "stop-waiting": "Stop Waiting",
};
const isWaitingDecision = (action: string): action is WaitingDecision =>
  Object.hasOwn(waitingTitles, action);

/** One source: what it needs, what it holds, its settings, its computers, and what to do with it. */
export class SourceScreen extends Screen {
  readonly #app: App;
  readonly #id: string;
  readonly #actions: SourceActions;
  readonly #counts: CountsMonitor;
  readonly #recent: RecentItems;
  readonly #settings: SettingsEditor;
  readonly #expanded = new Set<string>();
  #last: SourceRow | undefined;
  /** The command whose button shows that it is working. */
  #doing: string | undefined;

  constructor(app: App, id: string) {
    super();
    this.#app = app;
    this.#id = id;
    this.#actions = this.adopt(new SourceActions(app));
    this.#counts = this.adopt(new CountsMonitor(app.library.api));
    this.#recent = this.adopt(new RecentItems(app, id));
    this.#settings = this.adopt(
      new SettingsEditor(app, id, () => {
        const source = this.#source();
        return source !== undefined && policyOf(app, source).canReadAgain;
      }),
    );
    this.every(HEALTH_MS, () => app.library.health.refresh());
  }

  /** Moving it or signing in again can change what its settings are. */
  override shown(): void {
    void this.#settings.load();
  }

  render(): UiNode {
    const app = this.#app;
    const source = this.#source();
    if (source) this.#last = source;
    const removing = app.library.removing.find(({ id }) => id === this.#id);
    const known = source ?? removing ?? this.#last;
    const status = source && !removing && this.#status(source);
    return ui.page(
      {
        name: "source-settings",
        title: known ? sourceName(app, known) : "Source",
        subtitle: source && accountLabel(app, source),
        icon: known && sourceIcon(app, known),
        width: "reading",
        actions:
          status &&
          ui.badge({
            name: "source-settings-status",
            text: status.label ?? "",
            status: status.kind,
          }),
      },
      removing
        ? ui.statusCard({
            name: "source-settings-removing",
            kind: "working",
            title: `Removing ${sourceName(app, removing)}…`,
            message:
              "Omnesis is deleting what it collected. You can leave this page; removal continues.",
          })
        : source
          ? this.#content(source)
          : this.#absent(),
    );
  }

  #source(): SourceRow | undefined {
    return this.#app.library.sources?.find(({ id }) => id === this.#id);
  }

  #status(source: SourceRow): Status | undefined {
    const app = this.#app;
    const progress = this.#actions.progress(this.#id);
    const { historical } = policyOf(app, source);
    return shownStatus(
      sourceStatus(app, source, historical, app.library.health.get(this.#id)),
      progress,
    );
  }

  #absent(): UiNode {
    const { library, nav } = this.#app;
    if (library.sources === undefined) {
      return library.failure === undefined
        ? ui.skeleton({ name: "source-settings-loading", shape: "rows", count: 5 })
        : ui.statusCard({
            name: "source-settings-error",
            kind: "off",
            title: "Can’t reach your library right now",
            message: "Omnesis keeps trying and shows this source when it’s back.",
          });
    }
    return ui.statusCard({
      name: "source-settings-removed",
      kind: "ready",
      title: this.#last
        ? `${sourceName(this.#app, this.#last)} is removed`
        : "This source is no longer in your library",
      message: "What Omnesis collected is deleted. Your originals are where they were.",
      actions: ui.button({
        name: "source-settings-done",
        title: "Done",
        style: "suggested",
        isDefault: true,
        onActivate: () => nav.leave(this),
      }),
    });
  }

  #content(source: SourceRow): Children {
    const policy = policyOf(this.#app, source);
    const health = this.#app.library.health.get(this.#id);
    return [
      this.#actions.failures.map(({ id, title, message }) =>
        ui.statusCard({
          name: "source-settings-action-error",
          kind: "failed",
          title,
          message,
          actions: ui.button({
            name: "source-settings-action-retry",
            title: "Try Again",
            onActivate: () => this.#actions.retry(id),
          }),
          onClose: () => this.#actions.dismiss(id),
        }),
      ),
      this.#hero(source, policy),
      this.#stats(source, policy, health),
      this.#collection(source, policy, health),
      !policy.historical && this.#currency(health),
      !policy.historical && contentReadings(this.#app, this.#actions, source),
      this.#recent.render("Recently collected"),
      source.hasSettings !== false && this.#settings.render(),
      this.#devices(source, policy, health),
      this.#manage(source, policy),
    ];
  }

  #hero(source: SourceRow, policy: SourcePolicy): Children {
    const app = this.#app;
    const name = sourceName(app, source);
    if (policy.historical) {
      return ui.statusCard({
        name: "source-settings-history-only",
        kind: "off",
        icon: sourceIcon(app, source),
        title: "History only",
        message: `No computer collects ${name} any more. What it collected stays searchable. To go on collecting, add it again on a computer that has it.`,
      });
    }
    if (!source.enabled) {
      const lost = policy.canResume
        ? undefined
        : app.library.devices?.find(
            (device) => policy.members.includes(device.id) && needsReconnecting(device),
          );
      const away = lost?.id ?? policy.members[0];
      return ui.statusCard({
        name: "source-settings-paused",
        kind: "paused",
        icon: sourceIcon(app, source),
        title: `${name} is paused`,
        message: policy.canResume
          ? "What it collected stays searchable."
          : `What it collected stays searchable. Reconnect ${
              away ? collectorInSentence(app, away, source) : "a computer"
            } to resume it.`,
        actions: policy.canResume
          ? this.#button(source, "resume", "Resume", undefined, { style: "suggested" })
          : lost &&
            ui.button({
              name: "source-settings-fix",
              title: "Reconnect",
              style: "suggested",
              onActivate: () => openReconnect(app, lost),
            }),
      });
    }
    const groups = problemGroups(app, [source]);
    if (groups.length === 0) return this.#offline(source, policy);
    return groups.map((group, index) =>
      problemCard(app, group, {
        actions: this.#actions,
        name: index === 0 ? "source-settings-problem" : `source-settings-problem-${index}`,
        fixName: index === 0 ? "source-settings-fix" : `source-settings-fix-${index}`,
        expanded: this.#expanded.has(group.id),
        toggle: (open) => {
          if (open) this.#expanded.add(group.id);
          else this.#expanded.delete(group.id);
          this.changed();
        },
      }),
    );
  }

  /** Why nothing new comes in, without the owner having done anything wrong. */
  #offline(source: SourceRow, { members }: SourcePolicy): UiNode | undefined {
    const app = this.#app;
    if (app.library.health.get(this.#id)?.state !== "unavailable") return undefined;
    const [only] = members;
    const collector =
      members.length === 1 && only !== undefined
        ? collectorInSentence(app, only, source)
        : "the devices collecting it";
    return ui.statusCard({
      name: "source-settings-offline",
      kind: "off",
      title: `Omnesis can’t reach ${collector}`,
      message: "Collection resumes by itself, and what it collected stays searchable.",
    });
  }

  #stats(source: SourceRow, policy: SourcePolicy, health: SourceHealth | undefined): UiNode {
    const app = this.#app;
    const kind = app.library.descriptors.get(source.type);
    const count = this.#counts.items(source, kind?.primaryCount);
    const unit = health?.unitName ?? kind?.unitName ?? "items";
    const last =
      health?.lastSyncAt ?? source.lastSyncedAt ?? this.#counts.latest(source.id) ?? undefined;
    const facts: [string, string][] = [
      [capitalized(unit), !count ? "—" : app.formats.number(count)],
      ["Last collected", last ? capitalized(app.formats.relative(last)) : "—"],
      ["Collected on", collectedBy(app, source, policy.members)],
    ];
    return ui.grid(
      { name: "source-settings-stats", minTileWidth: 150, maxColumns: 3 },
      facts.map(([label, value]) =>
        ui.card(
          { key: label },
          ui.text({ text: label, style: "caption", tone: "secondary" }),
          ui.text({ text: value, style: "heading", maxLines: 1 }),
        ),
      ),
    );
  }

  /** Collection under way on the one computer, and what each device without a problem wants to say. */
  #collection(source: SourceRow, policy: SourcePolicy, health: SourceHealth | undefined): Children {
    if (!health || !source.enabled || policy.historical) return null;
    const app = this.#app;
    const all = reports(health);
    const [only] = all;
    return [
      all.length === 1 &&
        only?.state === "syncing" &&
        ui.progress({
          name: "source-settings-progress",
          label: progressLabel(app, only),
          value: progressFraction(only),
        }),
      // The card about a device's problem already speaks for that device, except for what only the
      // owner can answer.
      all.flatMap((report) =>
        spokenNotices(report)
          .filter(
            ({ actions }) =>
              problemKind(report) === undefined || actions?.some(isWaitingDecision) === true,
          )
          .map((notice, index) => {
            const { severity, title, detail, steps } = notice;
            const { deviceId } = report;
            return ui.statusCard({
              name: `source-settings-notice-${deviceId ?? source.deviceId}-${index}`,
              kind: noticeKinds[severity] ?? "off",
              title:
                all.length > 1 && deviceId
                  ? `On ${collectorInSentence(app, deviceId, source)}: ${title}`
                  : title,
              message: [detail, ...(steps ?? [])].filter(Boolean).join(" ") || undefined,
              actions: this.#answers(source, deviceId ?? source.deviceId, notice),
            });
          }),
      ),
    ];
  }

  /** The answers a notice asks for, when this version knows how to give them. */
  #answers(source: SourceRow, deviceId: string, { kind, actions }: HealthNotice): Children {
    return actions?.filter(isWaitingDecision).map((decision) =>
      ui.button({
        name: `source-settings-${decision}-${deviceId}`,
        // A device already set aside is not being waited for, so waiting starts again.
        title: kind === "set-aside" ? "Wait for It Again" : waitingTitles[decision],
        disabled: this.#actions.progress(source.id)?.busy,
        onActivate: () => this.#actions.decideWaiting(source, deviceId, decision),
      }),
    );
  }

  /** How current the source is as a whole, and each device's part where several collect it. */
  #currency(health: SourceHealth | undefined): UiNode | undefined {
    const app = this.#app;
    const line = (key: string, currency: SourceCurrency, device?: string): UiNode => {
      const { dates, note } = currencyFacts(app, currency);
      const [title = "", ...rest] = [device, ...dates, note].filter((text) => text !== undefined);
      return ui.row({
        name: `source-settings-currency-${key}`,
        title,
        subtitle: rest.join("\n") || undefined,
      });
    };
    const parts = (health?.members ?? []).flatMap(({ deviceId, currency }) =>
      deviceId && currency ? [{ deviceId, currency }] : [],
    );
    const whole = health?.currency;
    if (!whole && parts.length === 0) return undefined;
    return ui.group(
      { name: "source-settings-currency", title: "How current it is" },
      // With several devices, a whole that has no date says nothing its parts do not.
      whole &&
        (parts.length === 0 || currencyFacts(app, whole).dates.length > 0) &&
        line("whole", whole),
      parts.map(({ deviceId, currency }) => line(deviceId, currency, deviceName(app, deviceId))),
    );
  }

  #devices(
    source: SourceRow,
    policy: SourcePolicy,
    health: SourceHealth | undefined,
  ): UiNode | false {
    const app = this.#app;
    const { library, words } = app;
    const { members, joinable, historical } = policy;
    if (historical) {
      return ui.group(
        { title: "Device" },
        ui.row({
          name: "source-settings-no-computers",
          title: "No device is collecting this source",
        }),
      );
    }
    const targets =
      source.multiDeviceMode === "exclusive"
        ? (library.descriptors.get(source.type)?.devices ?? []).filter(
            ({ id }) =>
              id !== source.deviceId && library.devices?.some((device) => device.id === id),
          )
        : [];
    const another = nextSetup(app, source.type, joinable) === "device";
    // One device with nothing to change is already named above.
    if (members.length === 1 && joinable.length + targets.length === 0 && !another) return false;
    const known = health ? reports(health) : [];
    return ui.group(
      { title: members.length > 1 ? "Devices" : "Device" },
      members.length === 0 &&
        ui.row({
          name: "source-settings-no-computers",
          title: "No device is collecting this source",
        }),
      members.map((id) => this.#member(source, policy, id, known)),
      targets.map(({ id }) =>
        ui.row({
          name: `source-settings-move-${id}`,
          icon: { symbol: "move" },
          title: `Move to ${deviceInSentence(app, id)}…`,
          onActivate: () =>
            app.nav.push(
              new SourceSetupScreen(app, source.type, { source, deviceId: id, purpose: "move" }),
            ),
        }),
      ),
      joinable.map((id) =>
        ui.row({
          name: `source-settings-join-${id}`,
          icon: { symbol: "add" },
          title: `Also collect on ${deviceInSentence(app, id)}`,
          disabled: this.#actions.progress(source.id)?.busy,
          onActivate: () => joinSource(app, this.#actions, source, id),
        }),
      ),
      another &&
        ui.row({
          name: "source-settings-another-device",
          icon: { symbol: "add" },
          title: nextSetupTitles.device,
          onActivate: () => app.nav.push(new SourceSetupScreen(app, source.type)),
        }),
      members.length === 0 &&
        targets.length + joinable.length === 0 &&
        ui.text({
          tone: "secondary",
          text: `Turn on a computer that collects it. ${words.ThisComputer} can’t.`,
        }),
    );
  }

  #member(
    source: SourceRow,
    policy: SourcePolicy,
    id: string,
    known: readonly MemberHealth[],
  ): UiNode {
    const app = this.#app;
    const report = known.find(({ deviceId }) => deviceId === id);
    const several = policy.members.length > 1;
    const here = hereOrThere(app, id) === "here";
    const kind = app.library.devices?.find((device) => device.id === id)?.kind ?? "";
    const phone = isPhone(kind);
    const menu: (MenuItem | false)[] = [
      policy.readsAgainAlone &&
        kind === "collector" && {
          id: "again",
          title: here ? "Read Again Here…" : "Read Again There…",
          symbol: "history",
        },
      policy.detachable.includes(id) && {
        id: "detach",
        title: here ? "Stop Collecting Here…" : "Stop Collecting There…",
        symbol: "disconnect",
        destructive: true,
      },
    ];
    const busy = this.#actions.progress(source.id)?.busy === true;
    const items = menu
      .filter((item): item is MenuItem => item !== false)
      .map((item) => (busy ? { ...item, disabled: true } : item));
    return ui.row({
      name: several ? `source-settings-computer-${id}` : "source-settings-computer",
      icon: { symbol: phone ? "phone" : "laptop" },
      title: deviceName(app, id, source),
      subtitle:
        report?.state === "syncing"
          ? progressLabel(app, report)
          : several && report?.lastSyncAt
            ? `Collected ${app.formats.relative(report.lastSyncAt)}`
            : undefined,
      // The page itself shows how far the only computer is.
      progress: several && report?.state === "syncing" ? progressFraction(report) : undefined,
      status:
        several && report
          ? sourceStatus(app, source, false, { ...report, members: null })
          : undefined,
      menu: items.length > 0 ? items : undefined,
      onMenu: (choice) =>
        app.run(
          choice === "detach"
            ? this.#actions.detach(source, id)
            : this.#actions.readAgain(source, id),
        ),
    });
  }

  #manage(source: SourceRow, policy: SourcePolicy): UiNode {
    const history = this.#app.library.descriptors.get(source.type)?.historyImport;
    const { enabled } = source;
    const others = [
      policy.canSync && this.#button(source, "sync", "Collect Now", "refresh"),
      enabled && !policy.historical && this.#button(source, "pause", "Pause", "pause"),
      policy.canReadAgain &&
        this.#button(source, "read-again", "Read Everything Again…", "history"),
      history &&
        !policy.historical &&
        this.#button(source, "history", `${history.label}…`, "download"),
      !policy.historical &&
        nextSetup(this.#app, source.type) === "account" &&
        this.#button(source, "set-up", nextSetupTitles.account, "add"),
    ].filter((button) => button !== false && button !== undefined);
    return ui.group(
      { title: "Manage" },
      ui.stack(
        {
          direction: "horizontal",
          gap: "tight",
          wrap: true,
          justify: others.length > 0 ? "fill" : "end",
        },
        others,
        this.#button(source, "remove", "Remove…", "delete", { style: "flat" }),
      ),
    );
  }

  #button(
    source: SourceRow,
    command: keyof typeof commandNames,
    title: string,
    symbol: SymbolName | undefined,
    extra: { style?: "suggested" | "flat" } = {},
  ): UiNode {
    const busy = this.#actions.progress(source.id)?.busy === true;
    return ui.button({
      ...extra,
      name: commandNames[command],
      title,
      symbol,
      busy: busy && this.#doing === command,
      disabled: busy,
      onActivate: () => {
        this.#doing = command;
        chooseInMenu(this.#app, this.#actions, source, command);
      },
    });
  }
}

const commandNames = {
  sync: "source-settings-collect",
  pause: "source-settings-pause",
  resume: "source-settings-resume",
  "read-again": "source-settings-read-again",
  history: "source-settings-history",
  "set-up": "source-settings-another-account",
  remove: "source-settings-remove",
};

const capitalized = (text: string): string => text.slice(0, 1).toUpperCase() + text.slice(1);
