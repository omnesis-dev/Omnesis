// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { usesLibraryOnly } from "../../app/lifecycle.js";
import { hasGuide, listSetting } from "../../library/descriptors.js";
import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { openCollecting, showSettings } from "../links.js";
import { companionGuide } from "./guide.js";
import { paramShape, settingShape, sourceField } from "./fields.js";
import { spokenError } from "./health.js";
import {
  accountLabel,
  deviceInSentence,
  deviceName,
  sourceIcon,
  sourceName,
  thisCollector,
} from "./identity.js";
import {
  SetupFlow,
  type Outcome,
  type Recovery,
  type SetupStage,
  type SetupTarget,
} from "./setup-flow.js";
import { NOTHING_CONNECTED } from "./sign-in.js";
import type { App } from "../../app/app.js";
import type { DevicePairing } from "../devices/pairing.js";
import type { SourceRow } from "../../library/library.js";

const recoveries: { readonly [R in Recovery]: { name: string; title: string } } = {
  retry: { name: "source-recovery-sign-in", title: "Try Again" },
  finish: { name: "source-recovery-registration", title: "Try Again" },
  credentials: { name: "source-recovery-credentials", title: "Check Your Access Key" },
  reenter: { name: "source-recovery-credentials", title: "Enter Them Again" },
  account: { name: "source-recovery-account", title: "Use Another Account" },
};

/** How soon the page notices a computer that can collect the source, while it knows none. */
const UNAVAILABLE_MS = 5_000;

/** The page that connects one kind of source, or brings one that is already there back to work. */
export class SourceSetupScreen extends Screen {
  readonly #app: App;
  readonly #type: string;
  readonly #target: SetupTarget | undefined;
  readonly #flow: SetupFlow;
  readonly #catalogue: Screen | undefined;
  readonly #chosen = new Set<string>();
  /** The accounts found that the choice above is about. */
  #offered: readonly string[] | undefined;
  #settings = false;
  #pairing: DevicePairing | undefined;

  /** @param catalogue The list this kind of source was chosen from, which is done with as well. */
  constructor(app: App, type: string, target?: SetupTarget, catalogue?: Screen) {
    super();
    this.#catalogue = catalogue;
    this.#app = app;
    this.#type = type;
    this.#target = target;
    this.#flow = this.adopt(new SetupFlow(app, type, target));
    this.own(app.library.subscribe(() => this.#flow.follow()));
    this.own(() => this.#pairing?.dispose());
    void app.library.descriptors.refresh();
    if (this.#flow.unknownComputer) void app.library.refresh();
    this.every(UNAVAILABLE_MS, async () => {
      const { descriptor, deviceId, unknownComputer } = this.#flow;
      if ((deviceId !== undefined && !unknownComputer) || (descriptor && hasGuide(descriptor)))
        return;
      // A computer that just came on, or just joined, is not in the last lists that were read.
      await Promise.all([app.library.refresh(), app.library.descriptors.refresh()]);
    });
  }

  render(): UiNode {
    const app = this.#app;
    const flow = this.#flow;
    const { descriptor } = flow;
    const done = flow.stage.kind === "done";
    return ui.page(
      {
        name: "source-setup",
        title: this.#title(),
        subtitle: done ? undefined : descriptor?.description || undefined,
        icon: sourceIcon(app, this.#identity),
        width: "reading",
      },
      this.#content(),
      flow.notices.map((notice, index) =>
        ui.statusCard({
          key: `notice-${index}`,
          kind: "off",
          title: spokenError(notice.title),
          message: notice.detail ? spokenError(notice.detail) : undefined,
        }),
      ),
    );
  }

  get #identity(): { type: string; accountId: string } {
    return this.#target?.source ?? { type: this.#type, accountId: "" };
  }

  get #name(): string {
    return sourceName(this.#app, this.#identity);
  }

  #title(): string {
    const target = this.#target;
    const { stage, deviceId } = this.#flow;
    if (stage.kind === "done") {
      if (target?.purpose === "move") return `${this.#name} moved`;
      return stage.outcome.added.length > 0 ? `${this.#name} added` : `${this.#name} is connected`;
    }
    if (target?.purpose === "signIn") return `Sign in to ${this.#name} again`;
    if (stage.kind !== "move" && target?.purpose !== "move") return `Connect ${this.#name}`;
    const moves =
      deviceId === undefined
        ? `Move ${this.#name}`
        : `Move ${this.#name} to ${deviceInSentence(this.#app, deviceId)}`;
    return stage.kind === "move" || stage.kind === "form" ? `${moves}?` : moves;
  }

  #content(): Children {
    const app = this.#app;
    const { descriptor, stage } = this.#flow;
    if (!descriptor) return this.#unknown();
    if (!this.#target && hasGuide(descriptor)) {
      return companionGuide(app, descriptor, this.#pairing, (pairing) => {
        this.#pairing = this.adopt(pairing);
        this.changed();
      });
    }
    switch (stage.kind) {
      case "form":
        return this.#form();
      case "working":
        return [
          ui.skeleton({ shape: "rows", count: Math.max(1, this.#flow.params.length) }),
          ui.progress({ name: "source-setup-progress", label: stage.label }),
        ];
      case "access":
        return stage.step.render({ chooseFolder: () => this.#flow.startOver() });
      case "credentials":
        return stage.step.render();
      case "signIn":
        return [stage.step.render(), this.#cancel()];
      case "accounts":
        return this.#accounts(stage.accounts);
      case "move":
        return this.#move(stage.source, () => this.#flow.decide("move"));
      case "done":
        return this.#done(stage.outcome);
      case "cancelled":
        return this.#cancelled(stage);
      case "failed":
        return this.#failed(stage);
    }
  }

  /** The list of kinds is still on its way, or no computer that is on offers this one. */
  #unknown(): Children {
    const { library, words } = this.#app;
    if (library.descriptors.items === undefined) return ui.skeleton({ shape: "rows", count: 3 });
    const state = this.#app.session.state;
    // This computer may be the one that could, once it collects at all.
    const canStart = state !== undefined && usesLibraryOnly(state);
    return ui.statusCard({
      name: "source-setup-unavailable",
      kind: "off",
      title: `No computer that is on can collect ${this.#name}`,
      message: canStart
        ? `Collect from ${words.thisComputer}, or turn on a computer that collects it. This page moves on by itself.`
        : "Turn on a computer that collects it, or connect one. This page moves on by itself.",
      actions: [
        ui.button({
          name: "source-setup-devices",
          title: "Open Devices",
          onActivate: () => this.#app.show("devices"),
        }),
        canStart &&
          ui.button({
            name: "source-setup-start-collecting",
            title: `Collect from ${words.thisComputerTitle}`,
            style: "suggested",
            onActivate: () => openCollecting(this.#app),
          }),
      ],
    });
  }

  #cancel(): UiNode {
    return ui.stack(
      { direction: "horizontal", justify: "start" },
      ui.button({
        name: "source-cancel-sign-in",
        title: "Cancel Sign-In",
        onActivate: () => (this.#target ? this.#app.nav.leave(this) : this.#flow.startOver()),
      }),
    );
  }

  #form(): Children {
    const app = this.#app;
    const flow = this.#flow;
    const target = this.#target;
    const hosts = flow.hosts;
    const deviceId = flow.deviceId;
    if (deviceId === undefined) {
      return app.library.devices === undefined
        ? ui.skeleton({ shape: "rows", count: 3 })
        : this.#unknown();
    }
    // Settings that turned up later would push Connect from under the pointer.
    if (flow.unknownComputer) return ui.skeleton({ shape: "rows", count: 3 });
    const local = deviceId === thisCollector(app);
    const elsewhere = !target && !local && thisCollector(app) !== undefined;
    const failure =
      flow.formFailure !== undefined &&
      ui.statusCard({
        name: "source-setup-error",
        kind: "failed",
        title: `Couldn’t connect ${this.#name}`,
        message: flow.formFailure,
        actions: this.#openSettings(),
      });
    const fields = flow.params.map((param) =>
      sourceField(app, {
        name: `source-param-${param.name}`,
        field: {
          ...paramShape(param, listSetting(flow.descriptor, param)),
          required: param.required === true,
        },
        value: flow.value(param.name),
        error: flow.error(param.name),
        disabled: flow.busy,
        local,
        onChange: (value) => flow.setValue(param.name, String(value)),
        onSubmit: () => flow.connect(),
      }),
    );
    if (target?.purpose === "move") {
      const asked = fields.length > 0 && ui.group({}, fields);
      return [failure, this.#move(target.source, () => flow.connect(), asked)];
    }
    const provider = flow.descriptor?.provider?.name ?? this.#name;
    // A folder on the computer is all such a source asks for, whatever its declaration calls it.
    const readsFolder = flow.params.some(
      (param) => param.type === "path" || listSetting(flow.descriptor, param)?.of?.kind === "path",
    );
    const settings = this.#moreSettings(local);
    const choosesHost = !target && hosts.length > 1;
    const asks = fields.length > 0 || settings !== false || choosesHost;
    const signsIn = flow.descriptor?.hasAuthFlow === true && !target && !readsFolder;
    const connect = ui.stack(
      { direction: "horizontal", justify: "start" },
      ui.button({
        name: "source-setup-continue",
        title: signsIn ? `Sign In with ${provider}` : "Connect",
        ...(signsIn ? { symbol: "external" as const } : {}),
        style: "suggested",
        isDefault: true,
        busy: flow.busy,
        disabled: flow.busy,
        onActivate: () => flow.connect(),
      }),
    );
    return [
      failure,
      elsewhere &&
        !hosts.some(({ id }) => id === thisCollector(app)) &&
        ui.text({
          name: "source-setup-elsewhere",
          tone: "secondary",
          text: `${app.words.ThisComputer} can’t collect ${this.#name}. ${deviceName(app, deviceId)} can, and what it collects is searchable here too.`,
        }),
      asks &&
        ui.group(
          {},
          choosesHost &&
            ui.selectRow({
              name: "source-setup-computer",
              title: "Read from",
              value: deviceId,
              disabled: flow.busy,
              options: hosts.map(({ id }) => ({ value: id, title: deviceName(app, id) })),
              onChange: (id) => flow.chooseHost(id),
            }),
          fields,
          settings,
        ),
      signsIn && !asks
        ? ui.card(
            { name: "source-setup-sign-in", padded: true },
            ui.text({ style: "heading", text: `Allow Omnesis to read ${this.#name}` }),
            ui.text({
              text:
                flow.descriptor?.authType === "oauth"
                  ? "Sign in and approve the access Omnesis asks for."
                  : "Omnesis shows each step of the sign-in here.",
            }),
            connect,
          )
        : connect,
    ];
  }

  #moreSettings(local: boolean): UiNode | false {
    const flow = this.#flow;
    const settings = flow.addTimeSettings;
    const wrong = settings.some(({ field }) => flow.error(field.name) !== undefined);
    return (
      settings.length > 0 &&
      ui.expander(
        {
          name: "source-setup-settings",
          title: "More settings",
          subtitle: "You can change these later too.",
          expanded: this.#settings || wrong,
          onToggle: (open) => {
            this.#settings = open;
            this.changed();
          },
        },
        settings.map(({ field }) =>
          sourceField(this.#app, {
            name: `source-setting-${field.name}`,
            field: { ...settingShape(field), required: false },
            value: flow.setting(field),
            unset: "Automatic",
            error: flow.error(field.name),
            disabled: flow.busy,
            local,
            onChange: (value) => flow.setSetting(field.name, value),
          }),
        ),
      )
    );
  }

  #accounts(accounts: readonly string[]): Children {
    if (this.#offered !== accounts) {
      this.#offered = accounts;
      this.#chosen.clear();
      for (const account of accounts) this.#chosen.add(account);
    }
    const flow = this.#flow;
    return [
      ui.group(
        { title: accounts.length === 1 ? "Account found" : "Choose the accounts to connect" },
        accounts.map((account) =>
          ui.checkRow({
            name: `source-account-${account}`,
            title:
              account === "local" && flow.deviceId !== undefined
                ? deviceName(this.#app, flow.deviceId)
                : account,
            icon: sourceIcon(this.#app, { type: this.#type, accountId: account }),
            value: this.#chosen.has(account),
            onChange: (chosen) => {
              if (chosen) this.#chosen.add(account);
              else this.#chosen.delete(account);
              this.changed();
            },
          }),
        ),
      ),
      ui.stack(
        { direction: "horizontal", gap: "normal", justify: "start" },
        ui.button({
          name: "source-accounts-connect",
          title: "Connect",
          style: "suggested",
          isDefault: true,
          disabled: this.#chosen.size === 0,
          onActivate: () => flow.decide({ accounts: [...this.#chosen] }),
        }),
        flow.descriptor?.hasAuthFlow === true &&
          ui.button({
            name: "source-accounts-another",
            title: "Use Another Account",
            onActivate: () => flow.decide("another"),
          }),
      ),
    ];
  }

  #move(source: SourceRow, move: () => void, fields: Children = null): Children {
    const app = this.#app;
    const flow = this.#flow;
    const to = flow.deviceId!;
    const where = deviceName(app, to);
    return [
      ui.text({
        name: "source-move-consequence",
        text: source.enabled
          ? `${where} collects it from now on. What’s already in your library stays, and nothing changes on the other computer’s files or sign-ins.`
          : `When you resume it, ${deviceInSentence(app, to)} collects it. What’s already in your library stays.`,
      }),
      !source.enabled &&
        ui.statusCard({
          name: "source-move-paused",
          kind: "paused",
          title: "It stays paused",
          message: "Moving it doesn’t resume it.",
        }),
      fields,
      ui.stack(
        { direction: "horizontal", gap: "normal", justify: "fill" },
        ui.button({
          name: "source-move-keep",
          title: "Keep It Where It Is",
          onActivate: () => app.nav.leave(this),
        }),
        ui.button({
          name: "source-move-confirm",
          title: "Move",
          style: "suggested",
          busy: flow.busy && flow.stage.kind === "form",
          disabled: flow.busy && flow.stage.kind === "form",
          onActivate: move,
        }),
      ),
    ];
  }

  /** The accounts as the owner knows them. One that is all there is of its kind has no name. */
  #named(accounts: readonly string[]): string[] {
    return accounts.flatMap((accountId) => {
      const row = this.#app.library.sources?.find(
        (source) => source.type === this.#type && source.accountId === accountId,
      );
      const id = `${this.#type}:${accountId}`;
      return accountLabel(this.#app, row ?? { id, type: this.#type, accountId }) ?? [];
    });
  }

  #outcome({ added, renewed, paused }: Outcome): { title: string; message?: string } {
    const list = new Intl.ListFormat("en");
    if (paused) {
      return { title: "Still paused", message: "Resume it from Sources when you’re ready." };
    }
    const were = renewed.length > 1 ? "were" : "was";
    const again = `${list.format(this.#named(renewed)) || this.#name} ${were} already connected`;
    const fresh = `${renewed.length > 1 ? "Their" : "Its"} sign-in was renewed.`;
    if (added.length > 0) {
      const accounts = this.#named(added);
      const reading = `Omnesis is reading ${added.length > 1 ? "them" : "it"} now`;
      const more = renewed.length > 0 ? `${again}. ${fresh}` : "";
      return accounts.length > 0
        ? { title: `Connected as ${list.format(accounts)}`, message: `${reading}. ${more}`.trim() }
        : { title: reading, ...(more ? { message: more } : {}) };
    }
    if (renewed.length > 0) return { title: again, message: fresh };
    return {
      title: "Collecting now",
      message: "New items appear in your library as Omnesis reads them.",
    };
  }

  #done(outcome: Outcome): Children {
    return ui.statusCard({
      name: "source-setup-added",
      kind: outcome.paused ? "paused" : "ready",
      ...this.#outcome(outcome),
      actions: ui.button({
        name: "source-setup-done",
        title: "Done",
        style: "suggested",
        isDefault: true,
        onActivate: () => this.#finish(),
      }),
    });
  }

  /** Setup and the catalogue it was chosen from close together, back to the page that opened them. */
  #finish(): void {
    this.#app.nav.leave(this.#catalogue ?? this);
  }

  #cancelled({ message }: Extract<SetupStage, { kind: "cancelled" }>): Children {
    return [
      ui.statusCard({
        name: "source-auth-cancelled",
        kind: "off",
        // A provider that gave a reason may have turned the account down itself.
        title: message === NOTHING_CONNECTED ? "Sign-in cancelled" : "Nothing was connected",
        message,
        actions: ui.button({
          ...recoveries.retry,
          style: "suggested",
          onActivate: () => this.#flow.recover("retry"),
        }),
      }),
      this.#leave("Close"),
    ];
  }

  #failed({ title, message, offers }: Extract<SetupStage, { kind: "failed" }>): Children {
    const flow = this.#flow;
    return [
      ui.statusCard({
        name: "source-auth-attention",
        kind: "failed",
        title,
        message,
        actions: [
          this.#openSettings(),
          offers.map((offer, index) =>
            ui.button({
              ...recoveries[offer],
              ...(index === 0 && !flow.needsAccount ? { style: "suggested" as const } : {}),
              onActivate: () => flow.recover(offer),
            }),
          ),
        ],
      }),
      this.#leave(this.#target?.purpose === "signIn" ? "Cancel Sign-In" : "Cancel"),
    ];
  }

  /** Where the owner connects the Omnesis account that the provider asks for. */
  #openSettings(): UiNode | false {
    return (
      this.#flow.needsAccount &&
      ui.button({
        name: "source-recovery-settings",
        title: "Open Settings",
        style: "suggested",
        onActivate: () => showSettings(this.#app, "general"),
      })
    );
  }

  /** Away from a setup that stopped, or back to its form. */
  #leave(title: string): UiNode {
    const flow = this.#flow;
    const entered = flow.params.length + flow.addTimeSettings.length > 0;
    return ui.stack(
      { direction: "horizontal", justify: "start", wrap: true },
      ui.button({
        name: "source-setup-cancel",
        title,
        onActivate: () => this.#app.nav.leave(this),
      }),
      (this.#target ? this.#target.purpose !== "signIn" && entered : true) &&
        ui.button({
          name: "source-setup-form",
          title: entered ? "Change What You Entered" : "Start Over",
          onActivate: () => flow.startOver(),
        }),
    );
  }
}
