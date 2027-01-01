// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { plainName, providerName } from "../../library/model-names.js";
import { LibraryRefusal } from "../../library/api.js";
import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import {
  canCheck,
  catalogRole,
  currentChoice,
  defaultsToAgent,
  followsAgent,
  isOnHost,
  listChoices,
  recentChoices,
  selectService,
  serviceOf,
  servicesFor,
  setupLine,
  unresolvedReason,
  USES_AGENT,
  wordsForRole,
  type AiService,
  type ModelChoice,
  type ModelService,
} from "./ai-choices.js";
import { AiServicesScreen, openService, ServerScreen } from "./ai-services.js";
import { askToDescribe, CAPTION_ROLE } from "./ai-descriptions.js";
import { CHARGES, IMAGE_ROLE } from "./ai-images.js";
import { pendingCard } from "./ai-pending.js";
import { privateExplanation, privateMark, serviceIcon } from "./ai-marks.js";
import { BUILT_IN, nativeNotes, nativeRuntimes, usesBuiltIn } from "./ai-native.js";
import { knownReason } from "./ai-reason.js";
import { unavailable, Work } from "./shared.js";
import type { App } from "../../app/app.js";
import type { AiSettings } from "./ai-settings.js";
import type { Icon } from "../../protocol/shapes.js";
import type {
  AssignmentDisplay,
  Capability,
  ModelControl,
  ModelsOverview,
  Preset,
} from "./ai-schema.js";

const FILTER_FROM = 8;

/** What the number of waiting files leaves out: they are read as part of each sync. */
const READ_WHILE_SYNCING =
  "Files are read while each source syncs. Files in items a source has not reached yet are not counted.";

/** Services offered before the owner asks for all of them. */
const OFFERED = 3;

/** Who runs the services that are named after a product. */
const companies: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  "claude-code": "Anthropic",
  codex: "OpenAI",
};

/** Choosing the model for one kind of work: the service first, then one of its models. */
export class CapabilityScreen extends Screen {
  readonly #app: App;
  readonly #ai: AiSettings;
  readonly #role: string;
  readonly #work = this.adopt(new Work());
  #service: string | undefined;
  #query = "";
  #all = false;
  /** Whether the model in use answered the last check. */
  #answered = false;

  constructor(app: App, ai: AiSettings, role: string, service?: string) {
    super();
    this.#app = app;
    this.#ai = ai;
    this.#role = role;
    this.#service = service;
    this.own(ai.subscribe(() => this.changed()));
    this.own(ai.pending.follow(() => app.nav.top === this));
  }

  override shown(): void {
    void this.#ai.load();
    void this.#ai.pending.load();
  }

  render(): UiNode {
    const overview = this.#ai.overview;
    const capability = overview?.capabilities.find(({ role }) => role === this.#role);
    if (!overview || !capability) {
      return ui.page(
        { title: "Model" },
        overview || this.#ai.failed
          ? unavailable("model-unavailable", "This isn’t available right now.")
          : ui.skeleton({ shape: "rows", count: 5 }),
      );
    }
    const words = wordsForRole(capability);
    const services = servicesFor(this.#role, overview);
    const current = currentChoice(this.#role, services, overview);
    const follows = followsAgent(capability, overview);
    const chosen = follows ? undefined : current;
    const selected = selectService(services, this.#service, this.#role, overview);
    const pending = this.#ai.pending.of(this.#role);
    // The cards about pictures say themselves what waits, once a model is chosen.
    const pictures = this.#role === IMAGE_ROLE || this.#role === CAPTION_ROLE;
    const describes = (this.#ai.descriptions.state?.state ?? "off") !== "off";
    return ui.page(
      { title: words.title, subtitle: words.detail, icon: { symbol: words.symbol } },
      this.#work.card(),
      this.#current(capability, overview, current),
      (!pictures || pending?.state === "off") &&
        pendingCard(this.#app, pending, {
          note: this.#role === "ocr" ? READ_WHILE_SYNCING : undefined,
          needsOwner: knownReason(overview.inference.assignments[this.#role]) !== undefined,
        }),
      this.#role === IMAGE_ROLE &&
        this.#ai.images.render(
          overview.capabilities.some(({ role }) => role === CAPTION_ROLE),
          this.#ai.descriptions.state,
          pending,
        ),
      this.#role === CAPTION_ROLE && [
        this.#ai.descriptions.render(pending),
        // Until a model describes pictures, fetching older ones is offered with image search.
        describes && this.#ai.images.older(this.#ai.descriptions.state),
      ],
      this.#recent(overview, services, current),
      this.#picker(services, selected, chosen),
      nativeNotes(this.#app, nativeRuntimes(this.#role, overview), selected?.key),
      this.#fallback(capability, overview),
      capability.providers ? this.#offers(capability.providers, overview) : this.#more(),
    );
  }

  /** What does this work when no model is chosen for it. */
  #fallback(capability: Capability, overview: ModelsOverview): UiNode | undefined {
    const agent = defaultsToAgent(capability);
    const follows = followsAgent(capability, overview);
    const chosen =
      overview.assignmentDisplays[this.#role]?.configured === true ||
      unresolvedReason(capability, overview) !== undefined;
    if (!agent && !chosen) return undefined;
    const row = {
      name: `model-choice-${this.#role}-none`,
      busy: this.#work.is("none"),
      disabled: this.#work.busy && !this.#work.is("none"),
    };
    return ui.group(
      {},
      agent
        ? ui.row({
            ...row,
            title: "Use Agent model",
            subtitle: "Follows changes to the model you choose for answers.",
            icon: { symbol: "answer" },
            selected: follows,
            ...(follows ? {} : { onActivate: () => void this.#useAgent() }),
          })
        : ui.row({
            ...row,
            title: "Don’t use a model for this",
            subtitle:
              this.#role === "agent"
                ? "Search keeps working; Omnesis won’t write answers."
                : this.#role === IMAGE_ROLE
                  ? "Pictures are found by their text only. The small copies stay until you delete them."
                  : this.#role === CAPTION_ROLE
                    ? "If you turn this off, new pictures get no description. Descriptions already written stay."
                    : "This work is skipped.",
            icon: { symbol: "off" },
            selected: false,
            onActivate: () => this.#useNone(),
          }),
    );
  }

  // What is in use

  #current(
    capability: Capability,
    overview: ModelsOverview,
    current: ModelChoice | undefined,
  ): Children {
    const display = overview.assignmentDisplays[this.#role];
    const follows = followsAgent(capability, overview);
    const reason = unresolvedReason(capability, overview);
    const known = knownReason(overview.inference.assignments[this.#role]);
    if (reason !== undefined) {
      return ui.statusCard({
        name: `model-current-${this.#role}`,
        kind: "attention",
        title: follows
          ? "The Agent model can’t do this work"
          : "The chosen model can’t do this work",
        message: known ?? `${reason.replace(/\.?$/, ".")} Choose another model below.`,
      });
    }
    if (!display?.configured) return this.#setup(overview, follows);
    const native = usesBuiltIn(this.#role, overview);
    const checkable = current && canCheck(this.#role, current.service, overview);
    const server = native ? undefined : this.#server(overview, display);
    const provider = native ? BUILT_IN : server?.name || providerName(display.providerLabel);
    const using = [plainName(display.modelName), provider].filter(Boolean).join(" · ");
    const starting = !display.available && this.#ai.starting(this.#role);
    const controls = this.#controls(overview);
    return [
      ui.statusCard(
        {
          name: `model-current-${this.#role}`,
          kind: display.available ? "ready" : starting ? "working" : "attention",
          title: display.available
            ? `Using ${using}`
            : starting
              ? `Starting ${using}`
              : known
                ? `${using} can’t be used right now`
                : native
                  ? `${plainName(display.modelName) || provider} can’t run yet`
                  : `${using} isn’t responding`,
          message:
            [
              follows && `${USES_AGENT}.`,
              server?.where,
              this.#answered && display.available && "It answered the check.",
              !display.available &&
                !starting &&
                (known ??
                  (native
                    ? "Choose another model below, or set it up on your library’s computer."
                    : `Choose another model below, or reconnect ${provider}.`)),
            ]
              .filter(Boolean)
              .join(" ") || undefined,
          actions:
            checkable &&
            ui.button({
              name: "model-check",
              title: "Check",
              tooltip: "Send this model a short test",
              busy: this.#work.is("check"),
              disabled: this.#work.busy && !this.#work.is("check"),
              onActivate: () => this.#check(current),
            }),
        },
        Boolean(display.confidential) && privateExplanation("model-private-explanation"),
      ),
      controls.length > 0 && ui.group({ key: "controls" }, controls),
    ];
  }

  /** A server the owner added, by the name they gave it, and where it runs. */
  #server(
    overview: ModelsOverview,
    display: AssignmentDisplay,
  ): { name: string; where: string | undefined } | undefined {
    const assignment = overview.inference.assignments[this.#role];
    if (
      !this.#app.library.imageUnderstanding ||
      assignment?.kind !== "http" ||
      display.providerId !== "http"
    ) {
      return undefined;
    }
    const name = assignment.backendKey ?? "";
    const url = overview.inference.backends[name]?.url;
    const host = isOnHost(url) ? "your library’s computer" : URL.parse(url ?? "")?.hostname;
    return { name, where: host && `It runs on ${host}.` };
  }

  #setup(overview: ModelsOverview, follows: boolean): UiNode {
    const setup = setupLine(this.#role, overview, (value) => this.#app.formats.bytes(value));
    const name = `model-setup-${this.#role}`;
    if (setup && setup.state !== "off") {
      return ui.statusCard({
        name,
        kind: setup.state === "failed" ? "attention" : "working",
        title: setup.text,
        message:
          setup.state === "failed"
            ? "You can choose another model below."
            : "Omnesis uses this model once it’s ready. You can choose another one below.",
      });
    }
    return ui.statusCard({
      name,
      kind: "off",
      title: "Not set up",
      message: [
        setup?.text,
        follows
          ? "Choose a model for answers, or select one here for this work."
          : "Choose a model below to turn this on.",
      ]
        .filter(Boolean)
        .join(" "),
    });
  }

  /** How hard the model in use thinks, when it lets the owner choose. */
  #controls(overview: ModelsOverview): UiNode[] {
    const assignment = this.#assigned(overview);
    if (!assignment) return [];
    const values = overview.modelSettings?.[this.#role]?.values ?? {};
    const controls = overview.modelControls[assignment]?.controls ?? [];
    return controls.flatMap((control) => {
      const name = `model-control-${control.key}`;
      const title = control.label ?? "Reasoning";
      const busy = this.#work.is(name);
      const change = (value: unknown) => this.#setControl(name, assignment, control, value, values);
      if (control.type === "boolean") {
        return ui.switchRow({
          name,
          title,
          value: values[control.key] !== false,
          busy,
          onChange: change,
        });
      }
      if (control.type !== "enum" || !control.values?.length) return [];
      const chosen = values[control.key];
      return ui.selectRow({
        name,
        title,
        value: chosen === undefined || chosen === null ? "" : String(chosen),
        options: [
          { value: "", title: "Automatic" },
          ...control.values.map((value) => ({
            value: String(value),
            title: sentence(String(value)),
          })),
        ],
        busy,
        onChange: (value) =>
          change(value === "" ? null : control.values!.find((item) => String(item) === value)),
      });
    });
  }

  #assigned(overview: ModelsOverview): string | undefined {
    const assignment = overview.inference.assignments[this.#role];
    if (!assignment?.model) return undefined;
    const key = assignment.backendKey ?? assignment.kind;
    return assignment.model.startsWith(`${key}/`) ? assignment.model : `${key}/${assignment.model}`;
  }

  #setControl(
    name: string,
    assignment: string,
    control: ModelControl,
    value: unknown,
    values: Readonly<Record<string, unknown>>,
  ): void {
    const next = Object.fromEntries(
      Object.entries({ ...values, [control.key]: value }).filter(([, item]) => item !== null),
    );
    void this.#work.run(name, "This setting didn’t change. Try again.", () =>
      this.#ai.setBehavior(this.#role, assignment, next, values),
    );
  }

  // Choosing

  #recent(
    overview: ModelsOverview,
    services: readonly ModelService[],
    current: ModelChoice | undefined,
  ): UiNode | undefined {
    const choices = recentChoices(overview.recentModels[this.#role] ?? [], services, current);
    if (choices.length === 0) return undefined;
    return ui.group(
      { title: "Recently used" },
      choices.map((choice) => {
        const service = services.find(({ key }) => key === choice.service)!;
        return this.#row(choice, service, current, "recent");
      }),
    );
  }

  #picker(
    services: readonly ModelService[],
    selected: ModelService | undefined,
    current: ModelChoice | undefined,
  ): UiNode {
    const role = this.#role;
    return ui.group(
      {
        title: "Choose a model",
        ...(services.some(({ onHost }) => !onHost)
          ? {
              description:
                "Models from an AI service receive the information each task needs. Private models keep it on your library’s computer.",
            }
          : {}),
      },
      services.length === 0
        ? ui.text({
            name: `model-choices-empty-${role}`,
            text: "No model can do this yet. Connect a service and its models appear here.",
          })
        : ui.selectRow({
            name: `model-backend-${role}`,
            title: "AI service",
            ...(selected && {
              value: selected.key,
              subtitle: selected.available ? serviceNote(selected) : "Not responding",
              icon: this.#serviceIcon(selected),
            }),
            options: services.map((service) => ({
              value: service.key,
              title: service.name,
              icon: this.#serviceIcon(service),
              ...(service.available
                ? service.confidential
                  ? { badge: "Private" }
                  : {}
                : { badge: "Not responding" }),
            })),
            onChange: (key) => {
              this.#service = key;
              this.#query = "";
              this.#all = false;
              this.changed();
            },
          }),
      selected && this.#models(selected, current),
    );
  }

  #serviceIcon({ brand, onHost }: ModelService): Icon {
    return this.#ai.icon(brand, onHost ? "computer" : "sparkle");
  }

  #models(service: ModelService, current: ModelChoice | undefined): Children {
    if (service.typed) return this.#typed(service);
    const { shown, others, beyond } = listChoices(service, this.#query, this.#all);
    return [
      service.choices.length >= FILTER_FROM &&
        ui.searchField({
          name: `model-search-${this.#role}`,
          value: this.#query,
          placeholder: "Find a model",
          onChange: (query) => {
            this.#query = query;
            this.changed();
          },
        }),
      shown.map((choice) => this.#row(choice, service, current, "choice")),
      shown.length === 0 &&
        ui.text({
          name: `model-search-empty-${this.#role}`,
          tone: "secondary",
          text:
            this.#query.trim() === ""
              ? `${service.name} suggests none of its models for this.`
              : `No model matches “${this.#query.trim()}”.`,
        }),
      beyond > 0 &&
        ui.text({
          tone: "secondary",
          style: "caption",
          text: `${this.#app.formats.number(beyond)} more. Type part of a name to find one.`,
        }),
      others > 0 &&
        this.#query.trim() === "" &&
        ui.button({
          name: `model-others-toggle-${this.#role}`,
          title: this.#all
            ? "Hide other models"
            : `Show ${this.#app.formats.number(others)} other ${others === 1 ? "model" : "models"}`,
          style: "link",
          onActivate: () => {
            this.#all = !this.#all;
            this.changed();
          },
        }),
    ];
  }

  /** A server that doesn’t say which models it has. */
  #typed(service: ModelService): UiNode {
    const model = this.#query.trim();
    const use = (): void => {
      if (model === "") return;
      const id = `${service.key}/${model}`;
      void this.#choose(
        {
          id,
          service: service.key,
          model,
          name: model,
          apply: { type: "assign", value: id },
          onHost: service.onHost,
          recommended: false,
          suggested: true,
        },
        service,
      );
    };
    return ui.textRow({
      name: "model-typed",
      label: "Model name",
      help: "This server doesn’t list its models. Type the name it gives the one to use.",
      value: this.#query,
      onChange: (query) => {
        this.#query = query;
        this.changed();
      },
      onSubmit: use,
      trailing: ui.button({
        name: "model-typed-use",
        title: "Use",
        disabled: model === "" || this.#work.busy,
        onActivate: use,
      }),
    });
  }

  #row(
    choice: ModelChoice,
    service: ModelService,
    current: ModelChoice | undefined,
    list: "recent" | "choice",
  ): UiNode {
    const inUse = choice.id === current?.id;
    const busy = this.#work.is(choice.id);
    const local = choice.service === "local";
    const download = this.#ai.overview?.activeDownloads.find(
      ({ modelId }) => local && modelId === choice.model,
    );
    const notes = [
      list === "recent" ? service.name : undefined,
      choice.suggested ? undefined : "Not typically used for this",
      choice.refused,
      choice.download && !download
        ? `${this.#app.formats.bytes(choice.download)} to download`
        : undefined,
      local && choice.download === undefined && !inUse ? "Downloaded" : undefined,
    ].filter((note) => note !== undefined);
    if (download) return this.#downloading(choice, download.progress ?? undefined);
    return ui.row({
      name: `model-${list}-${this.#role}-${choice.id}`,
      title: choice.name,
      ...(notes.length > 0 ? { subtitle: notes.join(" · ") } : {}),
      ...(list === "recent"
        ? { icon: this.#serviceIcon(service) }
        : choice.recommended
          ? { value: "Recommended" }
          : {}),
      selected: inUse,
      busy,
      disabled: choice.refused !== undefined || !service.available || (this.#work.busy && !busy),
      ...(inUse || choice.refused !== undefined
        ? {}
        : { onActivate: () => void this.#choose(choice, service) }),
      ...(local && choice.download === undefined && !inUse
        ? {
            menu: [
              { id: "delete", title: "Delete Download…", symbol: "delete", destructive: true },
            ],
            onMenu: () => void this.#deleteDownload(choice),
          }
        : {}),
    });
  }

  #downloading(
    choice: ModelChoice,
    progress: { downloadedBytes?: number | null; totalBytes?: number | null } | undefined,
  ): UiNode {
    const total = progress?.totalBytes ?? choice.download ?? 0;
    const done = progress?.downloadedBytes ?? 0;
    const { formats } = this.#app;
    return ui.statusCard(
      {
        name: `downloading-${choice.model}`,
        kind: "working",
        title: `Downloading ${choice.name}`,
        message: [
          total > 0 && `${formats.bytes(done)} of ${formats.bytes(total)}.`,
          this.#ai.awaits(this.#role, choice) && "Omnesis uses it once it’s here.",
        ]
          .filter(Boolean)
          .join(" "),
        actions: ui.button({
          name: `download-cancel-${choice.model}`,
          title: "Cancel",
          busy: this.#work.is(`cancel-${choice.id}`),
          onActivate: () => {
            void this.#work.run(`cancel-${choice.id}`, "The download didn’t stop. Try again.", () =>
              this.#ai.cancelDownload(choice.model),
            );
          },
        }),
      },
      ui.progress({
        name: `download-${choice.model}`,
        ...(total > 0 ? { value: Math.min(1, done / total) } : {}),
      }),
    );
  }

  #more(): UiNode {
    const kind = catalogRole(this.#role);
    const offers = this.#ai.services.filter(
      (service) => !service.connected && kind !== undefined && service.works.includes(kind),
    );
    return ui.group(
      { title: "Use another AI service" },
      offers.slice(0, OFFERED).map((service) =>
        ui.row({
          name: `model-service-${this.#role}-${service.id}`,
          title: service.name,
          subtitle: service.detail,
          icon: serviceIcon(this.#ai, service),
          trailing: [
            service.confidential && privateMark(),
            ui.button({
              name: `model-connect-${this.#role}-${service.id}`,
              title: "Connect…",
              onActivate: () =>
                openService(this.#app, this.#ai, service, () => this.#connected(service)),
            }),
          ],
        }),
      ),
      ui.row({
        name: `model-connect-${this.#role}`,
        title: "More AI services",
        icon: { symbol: "add" },
        onActivate: () =>
          this.#app.nav.push(
            new AiServicesScreen(this.#app, this.#ai, (service) => this.#connected(service)),
          ),
      }),
    );
  }

  /** The services for work that only certain ones can do, and a server of the owner's own. */
  #offers(providers: readonly Preset[], overview: ModelsOverview): UiNode {
    const connected = (service: AiService): void => this.#connected(service);
    const server = (start?: { name: string; address: string }): void =>
      this.#app.nav.push(new ServerScreen(this.#app, this.#ai, connected, start));
    const offers = providers.flatMap((preset) => {
      const service = serviceOf(`preset-${preset.id}`, overview);
      return service && !service.connected ? [{ preset, service }] : [];
    });
    return ui.group(
      { name: `model-services-${this.#role}`, title: "Add a service" },
      offers.map(({ preset, service }) => {
        const own = preset.kind === "local";
        return ui.row({
          name: `model-service-${this.#role}-${service.id}`,
          title: own ? `Your own server (${service.name})` : service.name,
          subtitle: service.detail,
          icon: own ? { symbol: "server" } : serviceIcon(this.#ai, service),
          onActivate: () =>
            own
              ? server({ name: preset.id, address: preset.defaultUrl ?? "" })
              : openService(this.#app, this.#ai, service, connected),
        });
      }),
      ui.row({
        name: `model-connect-${this.#role}`,
        title: "Other server",
        subtitle: "Any server that embeds both pictures and words.",
        icon: { symbol: "add" },
        onActivate: () => server(),
      }),
    );
  }

  /** Comes back from connecting a service with its models showing. */
  #connected(service: AiService): void {
    const { overview } = this.#ai;
    const found =
      overview &&
      servicesFor(this.#role, overview).find(
        ({ brand, key }) => brand === service.brand || service.id === `custom-${key}`,
      );
    this.#service =
      service.kind === "chatgpt"
        ? "codex"
        : service.kind === "claude-code"
          ? "claude-code"
          : found?.key;
    this.#query = "";
    this.changed();
  }

  // Changes

  async #choose(choice: ModelChoice, service: ModelService): Promise<void> {
    if (this.#work.busy) return;
    if (this.#role === CAPTION_ROLE) return this.#describeWith(choice, service);
    if (!(await this.#agrees(choice, service))) return;
    const allow = this.#ai.needsPermission(choice);
    if (choice.download !== undefined) {
      await this.#work.run(
        choice.id,
        "The download didn’t start. Check the free space on your library’s computer and try again.",
        () => this.#ai.download(this.#role, choice),
      );
      return;
    }
    const overview = this.#ai.overview;
    this.#answered = false;
    this.#ai.forgetAwaited(this.#role);
    if (overview && canCheck(this.#role, choice.service, overview)) {
      if (!(await this.#passes(choice, allow))) {
        // The owner agreed for a model that is not used after all.
        if (allow) this.#app.run(this.#ai.allowRemote(false));
        return;
      }
    }
    await this.#work.run(choice.id, "Omnesis couldn’t change this model. Try again.", () =>
      this.#ai.use(this.#role, choice),
    );
  }

  /** The library tries the model on a test picture itself, and refuses one that can't read it. */
  async #describeWith(choice: ModelChoice, service: ModelService): Promise<void> {
    const answer = await askToDescribe(this.#app, {
      model: choice.name,
      recipient: choice.onHost ? undefined : this.#recipient(service),
      state: this.#ai.descriptions.state,
    });
    if (!answer || this.disposed) return;
    this.#answered = false;
    let refusal: LibraryRefusal | undefined;
    const settings = "describeExisting" in answer ? { imageCaptions: answer } : {};
    await this.#work.run(choice.id, "Omnesis couldn’t change this model. Try again.", async () => {
      try {
        await this.#ai.use(this.#role, choice, settings);
      } catch (error) {
        if (!(error instanceof LibraryRefusal) || ![400, 422].includes(error.status)) throw error;
        refusal = error;
      }
    });
    if (refusal) {
      this.#work.fail(`${choice.name} can’t describe pictures. Choose another model.`, refusal);
    }
  }

  /** Who is sent the small copies when a service outside the library's computer reads them. */
  #recipient(service: ModelService): string {
    const company = companies[service.key];
    if (company) return company;
    const address = this.#ai.overview?.inference.backends[service.key]?.url;
    return URL.parse(address ?? "")?.hostname || service.name;
  }

  /** The owner learns who receives what before any model outside the library's computer is used. */
  async #agrees(choice: ModelChoice, service: ModelService): Promise<boolean> {
    const { nav } = this.#app;
    const again =
      "Omnesis prepares everything in your library again for this model. Search keeps working while it does.";
    if (!choice.onHost && this.#role === IMAGE_ROLE) {
      const recipient = this.#recipient(service);
      return nav.confirm({
        name: `model-role-confirm-${this.#role}`,
        title: `Send small copies of your pictures to ${recipient}?`,
        message: `${recipient} will receive the small copy of every picture Omnesis keeps, including phone photos, pictures from messages, email and files, and web page screenshots, and the words you search for. Originals are not sent. ${CHARGES} Other models you chose outside your library’s computer may also receive information.`,
        action: "Send Copies and Use",
      });
    }
    if (!choice.onHost) {
      return nav.confirm({
        name: `model-role-confirm-${this.#role}`,
        title: `Send information to ${service.name}?`,
        message:
          this.#role === "embedder"
            ? `${service.name} receives your documents as Omnesis prepares them for search. ${again} Other models you chose outside your library’s computer may also receive information.`
            : `${service.name} receives what Omnesis needs for this work. Other models you chose outside your library’s computer may also receive information.`,
        action: `Use ${choice.name}`,
      });
    }
    if (this.#role === "embedder") {
      return nav.confirm({
        name: "model-reindex",
        title: `Use ${choice.name}?`,
        message: again,
        action: `Use ${choice.name}`,
      });
    }
    return true;
  }

  /**
   * Tries the model first, so one that can’t do the work is not chosen by mistake. The library asks
   * a service outside its computer only once the owner’s permission is saved.
   */
  async #passes(choice: ModelChoice, allow: boolean): Promise<boolean> {
    const voice = this.#role === "transcriber";
    let refusal: string | undefined;
    const asked = await this.#work.run(
      choice.id,
      `${choice.name} didn’t answer. Try again, or choose another model.`,
      async () => {
        if (allow) await this.#ai.allowRemote(true);
        const answer = await this.#ai.verify(this.#role, choice, voice);
        if (!answer.supported && !answer.inconclusive) refusal = answer.detail ?? "";
      },
    );
    if (!asked) return false;
    if (refusal === undefined) return true;
    if (voice) {
      this.#work.fail(`${choice.name} can’t transcribe voice. Choose another model.`);
      return false;
    }
    return this.#app.nav.confirm({
      name: `model-use-anyway-${this.#role}`,
      title: `${choice.name} didn’t pass the check`,
      message: "It may not be able to do this work.",
      action: "Use Anyway",
    });
  }

  #check(choice: ModelChoice): void {
    this.#answered = false;
    void this.#work.run(
      "check",
      `${choice.name} didn’t answer. Try again, or choose another model.`,
      async () => {
        const answer = await this.#ai.verify(this.#role, choice, true);
        if (this.disposed) return;
        if (answer.supported) this.#answered = true;
        else if (answer.inconclusive) this.#work.fail("The check didn’t finish. Try again.");
        else this.#work.fail(`${choice.name} answered, but it can’t do this work.`);
      },
    );
  }

  async #useAgent(): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: `model-default-confirm-${this.#role}`,
      title: "Use the Agent model for this work?",
      message: "The model you choose for answers also receives what this work needs.",
      action: "Use Agent Model",
    });
    if (agreed) this.#useNone();
  }

  #useNone(): void {
    this.#answered = false;
    this.#ai.forgetAwaited(this.#role);
    void this.#work.run("none", "Omnesis couldn’t change this model. Try again.", () =>
      this.#ai.useNone(this.#role),
    );
  }

  async #deleteDownload(choice: ModelChoice): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "model-delete",
      title: `Delete ${choice.name}?`,
      message: "This frees the space it uses. You can download it again.",
      action: "Delete",
      destructive: true,
    });
    if (!agreed) return;
    await this.#work.run(choice.id, "The model wasn’t deleted. Try again.", () =>
      this.#ai.deleteModel(choice.model),
    );
  }
}

const sentence = (text: string): string => {
  const words = text.replaceAll(/[-_]/g, " ");
  return words.slice(0, 1).toUpperCase() + words.slice(1);
};

/** What tells a service apart, beside its name. */
function serviceNote({ onHost, confidential }: ModelService): string | undefined {
  if (onHost) return "Nothing leaves your library’s computer";
  return confidential ? "The provider can’t read what you send" : undefined;
}
