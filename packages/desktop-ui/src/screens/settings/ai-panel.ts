// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { notResponding, plainName, providerName } from "../../library/model-names.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import {
  aiServices,
  capabilities,
  followsAgent,
  setupLine,
  unresolvedReason,
  USES_AGENT,
  wordsForRole,
} from "./ai-choices.js";
import { CapabilityScreen } from "./ai-capability.js";
import { AiServicesScreen, openService } from "./ai-services.js";
import { CAPTION_ROLE, descriptionProgress } from "./ai-descriptions.js";
import { IMAGE_ROLE, imageProgress } from "./ai-images.js";
import { BUILT_IN, usesBuiltIn } from "./ai-native.js";
import { privateMark, serviceIcon } from "./ai-marks.js";
import { InstructionsScreen } from "./instructions.js";
import { Panel, unavailable } from "./shared.js";
import type { App } from "../../app/app.js";
import type { AiSettings } from "./ai-settings.js";
import type { AssignmentDisplay, Capability, ModelsOverview } from "./ai-schema.js";

/** What AI does in Omnesis, with which models, and the services they come from. */
export class AiPanel extends Panel {
  readonly #app: App;
  readonly #ai: AiSettings;

  constructor(app: App, ai: AiSettings) {
    super();
    this.#app = app;
    this.#ai = ai;
    this.own(ai.subscribe(() => this.changed()));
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
    return [
      this.#answers(overview),
      ui.group(
        { title: "What AI does in Omnesis" },
        capabilities(overview).map((capability) => this.#capability(capability, overview)),
      ),
      this.#services(overview),
      ui.group(
        { title: "Instructions" },
        ui.row({
          name: "ai-instructions",
          title: "Standing instructions",
          subtitle: "Tell Omnesis about you and how you like answers written.",
          icon: { symbol: "edit" },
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
    return display?.configured
      ? ui.statusCard({
          name: "ai-hero",
          kind: "attention",
          title: "Omnesis can’t answer right now",
          message: `${notResponding(display)} Choose another model or reconnect the service.`,
          actions: choose,
        })
      : ui.statusCard({
          name: "ai-hero",
          kind: "info",
          title: "Choose an AI model to get answers",
          message: "Search works without one.",
          actions: choose,
        });
  }

  #capability(capability: Capability, overview: ModelsOverview): UiNode {
    const words = wordsForRole(capability);
    const display = overview.assignmentDisplays[capability.role];
    const native = usesBuiltIn(capability.role, overview);
    const setup = setupLine(capability.role, overview, (value) => this.#app.formats.bytes(value));
    const unresolved = unresolvedReason(capability, overview) !== undefined;
    const follows = display?.configured === true && followsAgent(capability, overview);
    return ui.row({
      name: `model-capability-${capability.role}`,
      title: words.title,
      subtitle:
        (capability.role === IMAGE_ROLE && imageProgress(this.#app, this.#ai.images.state)) ||
        (capability.role === CAPTION_ROLE &&
          descriptionProgress(this.#app, this.#ai.descriptions.state)) ||
        (follows ? USES_AGENT : words.detail),
      icon: display?.configured
        ? this.#ai.icon(display.providerId, words.symbol)
        : { symbol: words.symbol },
      value:
        this.#using(display, native) ??
        (unresolved ? undefined : setup && setup.state !== "off" ? "Setting up…" : "Not set up"),
      trailing: Boolean(display?.confidential) && privateMark(),
      ...(unresolved ? { status: { kind: "attention" as const, label: "Unavailable" } } : {}),
      ...(display?.configured && !display.available
        ? {
            status: this.#ai.starting(capability.role)
              ? { kind: "working" as const, label: "Starting" }
              : { kind: "attention" as const, label: native ? "Can’t run yet" : "Not responding" },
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
    const connected = aiServices(overview, this.#ai.credentials).filter(
      (service) => service.connected,
    );
    return ui.group(
      { title: "AI services" },
      connected.map((service) =>
        ui.row({
          name: `ai-provider-${service.id}`,
          title: service.name,
          icon: serviceIcon(this.#ai, service),
          trailing: service.confidential && privateMark(),
          onActivate: () => openService(this.#app, this.#ai, service),
        }),
      ),
      ui.row({
        name: "ai-provider-more",
        title: "Connect an AI service",
        icon: { symbol: "add" },
        onActivate: () => this.#app.nav.push(new AiServicesScreen(this.#app, this.#ai)),
      }),
    );
  }

  #open(role: string): void {
    this.#app.nav.push(new CapabilityScreen(this.#app, this.#ai, role));
  }
}
