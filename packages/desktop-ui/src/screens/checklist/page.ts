// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { usesLibraryOnly } from "../../app/lifecycle.js";
import { Screen } from "../../app/navigator.js";
import { isAbort } from "../../library/api.js";
import { OwnerQuestion } from "../../library/owner-question.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { accountConnectedNote } from "../account-connected.js";
import { connectPhone, openCollecting, showAddSource, showSettings } from "../links.js";
import { collectorRefused } from "../devices/kinds.js";
import { ownerQuestionCard } from "../owner-question.js";
import { chatGptInvitation } from "../settings/ai-services.js";
import { canOfferChatGpt } from "../settings/ai-choices.js";
import { AiSettings } from "../settings/ai-settings.js";
import { InstallationReports } from "../settings/reports.js";
import { Connections, phones, type AssistantProgress } from "../sources/connections.js";
import { sourceIcon } from "../sources/identity.js";
import { SourceSetupScreen } from "../sources/setup.js";
import { KeepAwakeScreen } from "./keep-awake.js";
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

const DONE: Status = { kind: "ready" };
const NEEDS_OWNER: Status = { kind: "attention", label: "Needs you" };

const ASSISTANTS: Record<AssistantProgress, Pick<Step, "detail" | "status">> = {
  none: { detail: "ChatGPT, Claude and others" },
  finishing: { detail: "Finishing sign-in" },
  connected: { detail: "Connected", status: DONE },
  lapsed: { detail: "Needs signing in again", status: NEEDS_OWNER },
};

/** The rows about this computer. A matter stays at its place, whatever its state. */
const rows = [
  "library",
  "connection",
  "startup",
  "power",
  "sleep",
  "storage",
  "route",
  "access",
  "sources",
  "devices",
  "collecting",
] as const;
type RowId = (typeof rows)[number];

/** What this computer still needs, then what else the library can do. */
export class ChecklistScreen extends Screen {
  readonly #app: App;
  readonly #readiness: ChecklistReadiness;
  readonly #connections: Connections;
  readonly #reports: InstallationReports;
  readonly #ai: AiSettings;
  readonly #owner: OwnerQuestion;
  #model: z.infer<typeof answerModel> | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#readiness = app.readiness;
    this.own(this.#readiness.subscribe(() => this.changed()));
    this.#connections = this.adopt(new Connections(app));
    this.#reports = this.adopt(new InstallationReports(app));
    this.#ai = this.adopt(new AiSettings(app));
    this.#owner = this.adopt(new OwnerQuestion(app));
    void app.library.descriptors.refresh();
    this.every(MODEL_MS, () => this.#readModel());
  }

  override shown(): void {
    void this.#readiness.refreshComputer();
    void this.#owner.load();
  }

  render(): UiNode {
    return ui.page(
      { name: "setup", title: "Setup", width: "reading" },
      this.#hero(),
      this.#readiness.state !== "ready" && accountConnectedNote(this.#app),
      this.#computer(),
      this.#asksOwner && ownerQuestionCard(this.#app, this.#owner),
      this.#reports.notice(),
      // Every step needs the library, and which are done is not known without it.
      !this.#readiness.awaitsOtherComputer && this.#next(),
    );
  }

  /** Asked here once the library found an address that may be the owner's. People asks the rest. */
  get #asksOwner(): boolean {
    const { state } = this.#owner;
    return state.kind === "asking" ? state.candidate !== undefined : state.kind === "saved";
  }

  /** While ChatGPT is offered on its own, the step about answers would say the same again. */
  get #invitesChatGpt(): boolean {
    const { overview } = this.#ai;
    return overview !== undefined && !this.#app.session.restored && canOfferChatGpt(overview);
  }

  #hero(): UiNode {
    const { words } = this.#app;
    const { state, first } = this.#readiness;
    const name = "setup-hero";
    switch (state) {
      case "ready":
        return ui.statusCard({
          name,
          kind: "ready",
          title: "You’re all set",
          message: `Your library is ready to use on ${words.thisComputer}.`,
        });
      case "checking":
        return ui.statusCard({
          name,
          kind: "working",
          title: `Checking ${words.thisComputer}…`,
          message: "This takes a few seconds.",
        });
      case "attention":
        return first?.id === "connection" && this.#readiness.awaitsOtherComputer
          ? ui.statusCard({
              name,
              kind: "attention",
              title: "Your library can’t be reached",
              message: `It is kept on another computer. ${words.ThisComputer} connects again by itself.`,
            })
          : ui.statusCard({
              name,
              kind: "attention",
              title: first?.title ?? `Review setup on ${words.thisComputer}`,
              message: "Fix it below. Omnesis continues by itself.",
            });
    }
  }

  #computer(): Children {
    const { words, session } = this.#app;
    const { requirements, inPlace, first, pausesWhileAsleep } = this.#readiness;
    const useOnly = session.state !== undefined && usesLibraryOnly(session.state);
    const shown: (readonly [RowId, UiNode])[] = [
      ...requirements.map((one) => [one.id, this.#requirement(one, one.id === first?.id)] as const),
      ...inPlace.map(
        ({ id, title }) =>
          [
            id,
            ui.row({
              name: `setup-ready-${id}`,
              title,
              status: { kind: "ready" },
              statusLeads: true,
            }),
          ] as const,
      ),
    ];
    if (pausesWhileAsleep) {
      shown.push([
        "sleep",
        ui.row({
          name: "setup-sleep",
          title: `Your library pauses while ${words.thisComputer} sleeps`,
          subtitle: `Leave it open and plugged in when you want to reach your library from elsewhere.`,
          status: { kind: "info" },
          statusLeads: true,
          trailing: ui.button({
            name: "setup-keep-awake",
            title: "Keep It Awake…",
            onActivate: () => this.#app.nav.push(new KeepAwakeScreen(this.#app)),
          }),
        }),
      ]);
    }
    if (useOnly) {
      shown.push([
        "collecting",
        ui.row({
          name: "setup-library-only",
          title: `${words.ThisComputer} doesn’t collect`,
          subtitle: "Your other computers collect for your library.",
          status: { kind: "off" },
          statusLeads: true,
          onActivate: () => openCollecting(this.#app),
        }),
      ]);
    }
    if (shown.length === 0) return null;
    return ui.group(
      { name: "setup-readiness", title: words.ThisComputer },
      rows.flatMap((row) => shown.filter(([id]) => id === row).map(([, node]) => node)),
    );
  }

  #requirement({ id, state, title, detail }: Requirement, first: boolean): UiNode {
    const repair = state === "attention" ? this.#repair(id) : undefined;
    return ui.row({
      name: `setup-requirement-${id}`,
      title,
      subtitle: detail,
      status: { kind: state === "attention" ? "attention" : "working" },
      statusLeads: true,
      trailing:
        repair &&
        ui.button({
          name: repair.name,
          title: repair.title,
          // Reading how to do it repairs nothing yet, so that button stays plain.
          style: first && id !== "power" ? "suggested" : "normal",
          onActivate: repair.run,
        }),
    });
  }

  #repair(id: RequirementId): Repair | undefined {
    const app = this.#app;
    switch (id) {
      case "power":
        return {
          name: "setup-power",
          title: "Show Steps",
          run: () => app.nav.push(new KeepAwakeScreen(app)),
        };
      case "startup":
        return {
          name: "setup-startup",
          title: "Turn On…",
          run: () => app.run(app.call("openSystemSettings", { page: "startup" })),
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
        if (this.#readiness.awaitsOtherComputer) return undefined;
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
        if (collectorRefused(app)) {
          return {
            name: "setup-reconnect",
            title: "Reconnect…",
            run: () => openCollecting(app),
          };
        }
        return {
          name: "setup-open-devices",
          title: "Open Devices",
          run: () => app.show("devices"),
        };
    }
  }

  #chatGpt(): Children {
    const app = this.#app;
    return this.#invitesChatGpt && chatGptInvitation(app, this.#ai, () => showSettings(app, "ai"));
  }

  #next(): UiNode {
    const app = this.#app;
    const { library } = app;
    const { browser } = this.#connections;
    return ui.group(
      { title: "Optional steps" },
      this.#chatGpt(),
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
    const assistants = ASSISTANTS[this.#connections.assistantProgress ?? "none"];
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
      ...(this.#invitesChatGpt
        ? []
        : [
            {
              name: "setup-models",
              title: "Set up answers",
              detail: answers
                ? (model.modelName ?? "Ready")
                : model?.configured
                  ? "Your model needs you"
                  : "Choose a model for Ask",
              symbol: "sparkle" as const,
              tint: "violet" as const,
              status: answers ? DONE : model?.configured === true && NEEDS_OWNER,
              run: () => showSettings(app, "ai"),
            },
          ]),
      this.#phone(),
      {
        name: "setup-link",
        title: "Connect an assistant",
        detail: assistants.detail,
        symbol: "link",
        tint: "rose",
        status: assistants.status,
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
      return { ...tile, detail, status: NEEDS_OWNER };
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
