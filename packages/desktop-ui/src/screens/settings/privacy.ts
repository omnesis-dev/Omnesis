// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { providerName } from "../../library/model-names.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { capabilities, isOnHost, wordsForRole } from "./ai-choices.js";
import { privateMark } from "./ai-marks.js";
import { InstallationReports } from "./reports.js";
import { Panel, Work } from "./shared.js";
import type { App } from "../../app/app.js";
import type { AiSettings } from "./ai-settings.js";
import type { ModelsOverview } from "./ai-schema.js";

const QUIET_KINDS = new Set(["local", "disabled", "unresolved", "replay"]);

interface OutsideService {
  readonly role: string;
  readonly task: string;
  readonly provider: string;
  readonly brand: string;
  readonly confidential: boolean;
  /** False when the service can’t be used now, so nothing is sent. */
  readonly available: boolean;
}

/**
 * The work done by a service outside the library's computer. Work this application doesn't offer
 * a choice for is listed too, because it also sends information.
 */
function outsideServices(overview: ModelsOverview): OutsideService[] {
  const { assignments, backends } = overview.inference;
  const offered = capabilities(overview);
  const roles = offered.map(({ role }) => role);
  const others = Object.keys(assignments)
    .filter((role) => !roles.includes(role))
    .sort();
  return [...roles, ...others].flatMap((role) => {
    const assignment = assignments[role];
    const display = overview.assignmentDisplays[role];
    if (!assignment || !display?.configured || QUIET_KINDS.has(assignment.kind)) return [];
    if (assignment.onHost === true) return [];
    if (typeof assignment.onHost !== "boolean" && assignment.backendKey) {
      if (isOnHost(backends[assignment.backendKey]?.url)) return [];
    }
    const capability = overview.capabilities.find((item) => item.role === role);
    return {
      role,
      task: capability ? wordsForRole(capability).title : "Other AI work",
      provider: providerName(display.providerLabel),
      brand: display.providerId,
      confidential: Boolean(display.confidential),
      available: assignment.available !== false,
    };
  });
}

/** The work of each service together, so that a service is named once. */
const receivers = (services: readonly OutsideService[]): OutsideService[][] => [
  ...Map.groupBy(services, ({ brand, provider, available, confidential }) =>
    JSON.stringify([provider, brand, available, confidential]),
  ).values(),
];

/** What Omnesis reports about itself, and which AI services receive information. */
export class PrivacyPanel extends Panel {
  readonly #app: App;
  readonly #ai: AiSettings;
  readonly #work = this.adopt(new Work());
  readonly #reports: InstallationReports;
  /** The choice shown while the library saves it. */
  #remote: boolean | undefined;

  constructor(app: App, ai: AiSettings) {
    super();
    this.#app = app;
    this.#ai = ai;
    this.own(ai.subscribe(() => this.changed()));
    this.#reports = this.adopt(new InstallationReports(app));
  }

  render(): Children {
    const overview = this.#ai.overview;
    return [
      this.#work.card(),
      this.#reports.render(),
      overview
        ? this.#services(overview)
        : this.#ai.failed
          ? ui.statusCard({
              name: "privacy-unavailable",
              kind: "attention",
              title: "Omnesis couldn’t read which AI services are in use",
            })
          : ui.skeleton({ shape: "rows", count: 3 }),
      ui.text({
        name: "privacy-connection",
        style: "caption",
        tone: "secondary",
        text: "The connection service only carries encrypted traffic between your devices. It can’t read your library.",
      }),
    ];
  }

  #services(overview: ModelsOverview): UiNode {
    const allowed = this.#remote ?? overview.inference.allowRemoteInference;
    const services = outsideServices(overview);
    return ui.group(
      {
        name: "privacy-summary",
        title: "External AI services",
        description: "Search works without any AI service.",
      },
      ui.switchRow({
        name: "privacy-remote",
        title: "Use AI services outside your library’s computer",
        subtitle: allowed
          ? "The services you chose receive what their work needs."
          : "Nothing is sent to an AI service. Work that needs one is skipped.",
        icon: { symbol: "cloud" },
        value: allowed,
        onChange: (value) => void this.#setRemote(value, services),
      }),
      allowed &&
        receivers(services).map((tasks) => {
          const { role, brand, provider, available, confidential } = tasks[0]!;
          return ui.row({
            name: `privacy-service-${role}`,
            title: available ? `May send information to ${provider}` : `${provider} · Unavailable`,
            subtitle: tasks.map(({ task }) => task).join(" · "),
            icon: this.#ai.icon(brand, "cloud"),
            trailing: confidential && privateMark(),
          });
        }),
      allowed &&
        services.length === 0 &&
        ui.text({
          name: "privacy-no-services",
          tone: "secondary",
          text: "No external AI services are listed for your tasks.",
        }),
    );
  }

  async #setRemote(allow: boolean, services: readonly OutsideService[]): Promise<void> {
    if (this.#work.is("remote")) return;
    if (allow && services.length > 0) {
      const names = [...new Set(services.map(({ provider }) => provider))];
      const agreed = await this.#app.nav.confirm({
        name: "privacy-remote-confirm",
        title: "Send information to AI services?",
        message: `${new Intl.ListFormat("en").format(names)} will receive what ${names.length === 1 ? "its" : "their"} work needs from your library.`,
        action: "Allow",
      });
      if (!agreed) {
        this.changed();
        return;
      }
    }
    this.#remote = allow;
    await this.#work.run("remote", "Omnesis couldn’t save this choice. Try again.", () =>
      this.#ai.allowRemote(allow),
    );
    this.#remote = undefined;
    this.changed();
  }
}
