// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { usesLibraryOnly } from "../../app/lifecycle.js";
import { Screen } from "../../app/navigator.js";
import { isAbort } from "../../library/api.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { connectPhone, openCollecting, showAddSource, showSettings } from "../links.js";
import { InstallationReports } from "../settings/reports.js";
import { Connections, phones } from "../sources/connections.js";
import { sourceIcon } from "../sources/identity.js";
import { SourceSetupScreen } from "../sources/setup.js";
import type { App } from "../../app/app.js";
import type { ChecklistReadiness, Requirement, RequirementId } from "./readiness.js";
import type { IconTint, Status, SymbolName } from "../../protocol/shapes.js";

const MODEL_MS = 30_000;
const answerModel = z.looseObject({
  available: z.boolean().nullish(),
  configured: z.boolean().nullish(),
  modelName: z.string().nullish(),
});

interface Repair {
  readonly name: string;
  readonly title: string;
  readonly run: () => void;
}

interface Step {
  readonly name: string;
  readonly title: string;
  readonly detail: string;
  readonly symbol: SymbolName;
  readonly tint: IconTint;
  readonly status?: Status | false | undefined;
  readonly run: () => void;
}

const DONE: Status = { kind: "ready", label: "Done" };

/** What this computer still needs, then what else the library can do. */
export class ChecklistScreen extends Screen {
  readonly #app: App;
  readonly #readiness: ChecklistReadiness;
  readonly #connections: Connections;
  readonly #reports: InstallationReports;
  #model: z.infer<typeof answerModel> | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#readiness = app.readiness;
    this.own(this.#readiness.subscribe(() => this.changed()));
    this.#connections = this.adopt(new Connections(app));
    this.#reports = this.adopt(new InstallationReports(app));
    void app.library.descriptors.refresh();
    this.every(MODEL_MS, () => this.#readModel());
  }

  override shown(): void {
    void this.#readiness.refreshComputer();
  }

  render(): UiNode {
    return ui.page(
      { name: "setup", title: "Setup", width: "reading" },
      this.#hero(),
      this.#computer(),
      this.#reports.notice(),
      this.#next(),
    );
  }

  #hero(): UiNode | false {
    const { words } = this.#app;
    const { state, requirements } = this.#readiness;
    // One thing to put right says so in its own row.
    if (requirements.length < 2) return false;
    const attention = requirements.filter((one) => one.state === "attention").length;
    return state === "attention"
      ? ui.statusCard({
          name: "setup-hero",
          kind: "attention",
          title:
            attention === 1
              ? `One thing needs you on ${words.thisComputer}`
              : `${this.#app.formats.number(attention)} things need you on ${words.thisComputer}`,
          message: "Start with the first. Omnesis continues by itself.",
        })
      : ui.statusCard({
          name: "setup-hero",
          kind: "working",
          title: `Checking ${words.thisComputer}…`,
          message: "This takes a few seconds.",
        });
  }

  #computer(): Children {
    const { words, session } = this.#app;
    const { requirements, first, pausesWhileAsleep } = this.#readiness;
    const useOnly = session.state !== undefined && usesLibraryOnly(session.state);
    if (requirements.length === 0 && !pausesWhileAsleep && !useOnly) return null;
    return ui.group(
      { name: "setup-readiness", title: words.ThisComputer },
      requirements.map((requirement) =>
        this.#requirement(requirement, requirement.id === first?.id),
      ),
      pausesWhileAsleep &&
        ui.row({
          name: "setup-sleep",
          title: `Your library pauses while ${words.thisComputer} sleeps`,
          subtitle: `Leave it open and plugged in when you want to reach your library from elsewhere.`,
          status: { kind: "info" },
        }),
      useOnly &&
        ui.row({
          name: "setup-library-only",
          title: `${words.ThisComputer} doesn’t collect`,
          subtitle: "Your other computers collect for your library.",
          status: { kind: "off" },
          onActivate: () => openCollecting(this.#app),
        }),
    );
  }

  #requirement({ id, state, title, detail }: Requirement, first: boolean): UiNode {
    const repair = state === "attention" ? this.#repair(id) : undefined;
    return ui.row({
      name: `setup-requirement-${id}`,
      title,
      subtitle: detail,
      status: { kind: state === "attention" ? "attention" : "working" },
      trailing:
        repair &&
        ui.button({
          name: repair.name,
          title: repair.title,
          style: first ? "suggested" : "normal",
          onActivate: repair.run,
        }),
    });
  }

  #repair(id: RequirementId): Repair {
    const app = this.#app;
    switch (id) {
      case "power":
        return {
          name: "setup-power",
          title: "Open Settings",
          run: () => app.run(app.call("openSystemSettings", { page: "power" })),
        };
      case "storage":
        return {
          name: "setup-review-storage",
          title: "Review Storage",
          run: () => showSettings(app, "storage"),
        };
      case "route":
        return {
          name: "setup-review-connection",
          title: "Review",
          run: () => showSettings(app, "general"),
        };
      case "connection":
        return {
          name: "setup-source-connection",
          title: "Open Sources",
          run: () => app.show("sources"),
        };
      case "access":
        return {
          name: "setup-collection-access",
          title: "Give Access",
          run: () => app.show("sources"),
        };
      case "sources":
        return {
          name: "setup-open-sources",
          title: "Open Sources",
          run: () => app.show("sources"),
        };
      case "devices":
        return {
          name: "setup-open-devices",
          title: "Open Devices",
          run: () => app.show("devices"),
        };
    }
  }

  #next(): UiNode {
    const app = this.#app;
    const { library } = app;
    const { browser } = this.#connections;
    return ui.group(
      { title: "Optional steps" },
      ui.grid(
        { minTileWidth: 150 },
        this.#steps().map(({ name, title, detail, symbol, tint, status, run }) =>
          ui.tile({
            name,
            title,
            detail,
            icon: { symbol, tint },
            status: status || undefined,
            onActivate: run,
          }),
        ),
        browser &&
          library.sources !== undefined &&
          ui.tile({
            name: "setup-browser-extension",
            title: "Save the pages you read",
            detail: "With the Omnesis browser extension",
            icon: sourceIcon(app, { type: browser.id, accountId: "" }),
            onActivate: () => app.nav.push(new SourceSetupScreen(app, browser.id)),
          }),
      ),
    );
  }

  #steps(): Step[] {
    const app = this.#app;
    const { sources } = app.library;
    const { state } = app.session;
    const count = sources?.length ?? 0;
    const collects = state === undefined || !usesLibraryOnly(state);
    const assistants = this.#connections.assistants ?? 0;
    const model = this.#model;
    const answers = model?.configured === true && model.available === true;
    return [
      ...(collects
        ? [
            {
              name: "setup-sources",
              title: "Add your sources",
              detail:
                count === 0
                  ? "Mail, messages, notes and more"
                  : count === 1
                    ? "1 source in your library"
                    : `${app.formats.number(count)} sources in your library`,
              symbol: "source" as const,
              tint: "accent" as const,
              status: count > 0 && DONE,
              run: () => (count > 0 ? app.show("sources") : showAddSource(app)),
            },
          ]
        : []),
      {
        name: "setup-models",
        title: "Set up answers",
        detail: answers
          ? (model.modelName ?? "Ready")
          : model?.configured
            ? "Your model needs you"
            : "Choose a model for Ask",
        symbol: "sparkle",
        tint: "violet",
        status: answers ? DONE : model?.configured === true && { kind: "attention" },
        run: () => showSettings(app, "ai"),
      },
      this.#phone(),
      {
        name: "setup-link",
        title: "Connect an assistant",
        detail: assistants > 0 ? "Connected" : "ChatGPT, Claude and others",
        symbol: "link",
        tint: "rose",
        status: assistants > 0 && DONE,
        run: () => app.show("assistants"),
      },
    ];
  }

  #phone(): Step {
    const app = this.#app;
    const all = phones(app);
    const lost = all.filter(({ needsPairing }) => needsPairing === true);
    const tile = {
      name: "setup-iphone",
      title: "Connect your phone",
      symbol: "phone" as const,
      tint: "mint" as const,
      run: () => (all.length > 0 ? app.show("devices") : connectPhone(app)),
    };
    if (lost.length > 0) {
      const detail =
        all.length === 1 ? "Your phone needs to reconnect" : "A phone needs to reconnect";
      return { ...tile, detail, status: { kind: "attention" } };
    }
    if (all.length === 0) return { ...tile, detail: "Take your library with you" };
    const online = all.some((phone) => phone.online === true);
    return { ...tile, detail: online ? "Connected" : "Paired, currently offline", status: DONE };
  }

  async #readModel(): Promise<void> {
    try {
      const model = await this.#app.library.api.json("GET", "/agent/model", answerModel);
      if (this.disposed) return;
      this.#model = model;
      this.changed();
    } catch (error) {
      if (isAbort(error)) return;
      // The tile then only says what it is for.
    }
  }
}
