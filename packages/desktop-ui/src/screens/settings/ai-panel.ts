// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { notResponding, plainName, providerName } from "../../library/model-names.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import {
  aiServices,
  canOfferChatGpt,
  capabilities,
  chatGptModels,
  followsAgent,
  setupLine,
  unresolvedReason,
  USES_AGENT,
  wordsForRole,
} from "./ai-choices.js";
import { CapabilityScreen } from "./ai-capability.js";
import { AiServicesScreen, chatGptInvitation, openService } from "./ai-services.js";
import { CAPTION_ROLE, descriptionProgress } from "./ai-descriptions.js";
import { IMAGE_ROLE, imageProgress } from "./ai-images.js";
import { BUILT_IN, usesBuiltIn } from "./ai-native.js";
import { privateMark, serviceIcon } from "./ai-marks.js";
import { waitingLine } from "./ai-pending.js";
import { knownReason } from "./ai-reason.js";
import { InstructionsScreen } from "./instructions.js";
import { Panel, unavailable, Work } from "./shared.js";
import type { App } from "../../app/app.js";
import type { AiSettings } from "./ai-settings.js";
import type { AssignmentDisplay, Capability, ModelsOverview } from "./ai-schema.js";

/** Services listed before the owner asks for all of them, and named in the row that leads to those. */
const OFFERED = 3;

/** What AI does in Omnesis, with which models, and the services they come from. */
export class AiPanel extends Panel {
  readonly #app: App;
  readonly #ai: AiSettings;
  readonly #work = this.adopt(new Work());

  /** `visible`: whether this tab is in front. */
  constructor(app: App, ai: AiSettings, visible: () => boolean) {
    super();
    this.#app = app;
    this.#ai = ai;
    this.own(ai.subscribe(() => this.changed()));
    this.own(ai.pending.follow(visible));
  }

  override shown(): void {
    void this.#ai.pending.load();
  }

  render(): Children {
    const overview = this.#ai.overview;
    if (!overview) {
      return this.#ai.failed
        ? unavailable(
            "ai-unavailable",
            "Your AI settings aren’t available right now. Omnesis keeps trying.",
          )
        : ui.skeleton({ shape: "rows", count: 6 });
    }
    const { agent } = overview.assignmentDisplays;
    const answers = agent?.configured === true && agent.available;
    const work = ui.group(
      { key: "work", title: "What AI does in Omnesis" },
      capabilities(overview).map((capability) => this.#capability(capability, overview)),
    );
    const services = this.#services(overview);
    return [
      this.#work.card(),
      this.#answers(overview),
      // Until something answers, the services that could come first.
      ...(answers ? [work, services] : [services, work]),
      ui.group(
        { title: "Standing instructions" },
        ui.row({
          name: "ai-instructions",
          title: "Instructions for every answer",
          subtitle: "Tell Omnesis about you and how you like answers written.",
          icon: { symbol: "document" },
          onActivate: () => this.#app.nav.push(new InstructionsScreen(this.#app)),
        }),
      ),
    ];
  }

  /** Only when there is something for the owner to do about answers. */
  #answers(overview: ModelsOverview): UiNode | undefined {
    const display = overview.assignmentDisplays.agent;
    if (display?.configured && display.available) return undefined;
    const choose = ui.button({
      name: "ai-hero-change",
      title: "Choose a Model",
      style: "suggested",
      onActivate: () => this.#open("agent"),
    });
    if (display?.configured) {
      return ui.statusCard({
        name: "ai-hero",
        kind: "attention",
        title: "Omnesis can’t answer right now",
        message: `${notResponding(display)} Choose another model or reconnect the service.`,
        actions: choose,
      });
    }
    if (this.#invites(overview)) {
      return chatGptInvitation(this.#app, this.#ai);
    }
    if (this.#keptServices(overview)) {
      return ui.statusCard({
        name: "ai-hero",
        kind: "attention",
        title: "Choose an AI model to get answers",
        message:
          "Your services were kept after restoring. Choose which one answers your questions.",
        actions: choose,
      });
    }
    if (chatGptModels(overview).length > 0) {
      return ui.statusCard({
        name: "ai-hero",
        kind: "attention",
        title: "Finish setting up ChatGPT",
        message: "You’re signed in. Use ChatGPT to answer your questions.",
        actions: ui.button({
          name: "ai-hero-use-chatgpt",
          title: "Use ChatGPT",
          style: "suggested",
          busy: this.#work.is("chatgpt"),
          onActivate: () => this.#useChatGpt(),
        }),
      });
    }
    return ui.statusCard({
      name: "ai-hero",
      kind: "attention",
      title: "Choose an AI model to get answers",
      message: "Search works without one.",
      actions: choose,
    });
  }

  /** A restored library is asked about the services it already has instead. */
  #invites(overview: ModelsOverview): boolean {
    return !this.#app.session.restored && canOfferChatGpt(overview);
  }

  /** A restore keeps the services, and leaves the choice of what they may be used for. */
  #keptServices(overview: ModelsOverview): boolean {
    return (
      this.#app.session.restored &&
      aiServices(overview, this.#ai.credentials).some(({ connected }) => connected)
    );
  }

  #useChatGpt(): void {
    void this.#work.run("chatgpt", "Omnesis couldn’t start using ChatGPT. Try again.", () =>
      this.#ai.finishChatGptSignIn(),
    );
  }

  #capability(capability: Capability, overview: ModelsOverview): UiNode {
    const words = wordsForRole(capability);
    const display = overview.assignmentDisplays[capability.role];
    const native = usesBuiltIn(capability.role, overview);
    const setup = setupLine(capability.role, overview, (value) => this.#app.formats.bytes(value));
    const settingUp = setup?.state === "working" || setup?.state === "failed";
    const unresolved = unresolvedReason(capability, overview) !== undefined;
    const follows = display?.configured === true && followsAgent(capability, overview);
    return ui.row({
      name: `model-capability-${capability.role}`,
      title: words.title,
      subtitle:
        // How far a model’s own setup is matters more than what waits for it.
        (!settingUp && waitingLine(this.#app, this.#ai.pending.of(capability.role))) ||
        (capability.role === IMAGE_ROLE && imageProgress(this.#app, this.#ai.images.state)) ||
        (capability.role === CAPTION_ROLE &&
          descriptionProgress(this.#app, this.#ai.descriptions.state)) ||
        (follows ? USES_AGENT : (setup?.text ?? words.detail)),
      icon: display?.configured
        ? this.#ai.icon(display.providerId, words.symbol)
        : { symbol: words.symbol },
      value: this.#using(display, native) ?? (unresolved || settingUp ? undefined : "Not set up"),
      trailing: Boolean(display?.confidential) && privateMark(),
      ...(unresolved
        ? { status: { kind: "attention" as const, label: "Unavailable" } }
        : settingUp
          ? { status: { kind: "working" as const, label: "Setting up" } }
          : {}),
      ...(display?.configured && !display.available
        ? {
            status: this.#ai.starting(capability.role)
              ? { kind: "working" as const, label: "Starting" }
              : {
                  kind: "attention" as const,
                  label: knownReason(overview.inference.assignments[capability.role])
                    ? "Unavailable"
                    : native
                      ? "Can’t run yet"
                      : "Not responding",
                },
          }
        : {}),
      onActivate: () => this.#open(capability.role),
    });
  }

  #using(display: AssignmentDisplay | undefined, native: boolean): string | undefined {
    if (!display?.configured) return undefined;
    const provider = native ? BUILT_IN : providerName(display.providerLabel);
    return [plainName(display.modelName), provider].filter(Boolean).join(" · ");
  }

  #services(overview: ModelsOverview): UiNode {
    const services = aiServices(overview, this.#ai.credentials);
    const connected = services.filter((service) => service.connected);
    const invited = this.#invites(overview);
    // The likeliest ways to get answers are one step away.
    const offers = services
      .filter(({ connected, works }) => !connected && works.includes("agent"))
      .filter(({ kind }) => !(invited && kind === "chatgpt"))
      .slice(0, OFFERED);
    const others = services
      .filter((service) => !service.connected && !offers.includes(service))
      .filter(({ kind }) => !(invited && kind === "chatgpt"))
      .slice(0, OFFERED);
    return ui.group(
      {
        key: "services",
        title: invited
          ? "Other options"
          : connected.length === 0 && offers.length > 0
            ? "Connect a service you already use"
            : "AI services",
      },
      connected.map((service) =>
        ui.row({
          name: `ai-provider-${service.id}`,
          title: service.name,
          subtitle: service.detail,
          icon: serviceIcon(this.#ai, service),
          ...(service.silent
            ? { status: { kind: "attention", label: "Not responding" } }
            : { value: "Connected" }),
          trailing: service.confidential && privateMark(),
          onActivate: () => openService(this.#app, this.#ai, service),
        }),
      ),
      offers.map((service) =>
        ui.row({
          name: `ai-offer-${service.id}`,
          title: service.name,
          subtitle: service.detail,
          icon: serviceIcon(this.#ai, service),
          trailing: service.confidential && privateMark(),
          onActivate: () => openService(this.#app, this.#ai, service),
        }),
      ),
      ui.row({
        name: "ai-provider-more",
        title: connected.length + offers.length > 0 ? "More AI services" : "Connect an AI service",
        ...(others.length > 0 ? { subtitle: others.map(({ name }) => name).join(", ") } : {}),
        icon: { symbol: "add" },
        onActivate: () => this.#app.nav.push(new AiServicesScreen(this.#app, this.#ai)),
      }),
    );
  }

  #open(role: string): void {
    this.#app.nav.push(new CapabilityScreen(this.#app, this.#ai, role));
  }
}
