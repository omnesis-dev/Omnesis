// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { isSecureUrl } from "../../app/lifecycle.js";
import { plainName } from "../../library/model-names.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import {
  aiServices,
  answeringModel,
  backendOf,
  chatGptModels,
  isOnHost,
  knownPresets,
  serverAddressProblem,
  serverNameProblem,
  serviceOf,
  type AiService,
} from "./ai-choices.js";
import { CapabilityScreen } from "./ai-capability.js";
import { privateExplanation, privateMark, serviceIcon } from "./ai-marks.js";
import { unavailable, Work } from "./shared.js";
import type { App } from "../../app/app.js";
import type { AiSettings, ConnectOutcome } from "./ai-settings.js";
import type { LoginFlow, ModelCredential, Preset } from "./ai-schema.js";

const LONGEST_KEY = 4096;
const SIGN_IN_POLL_MS = 3000;

type Connected = (service: AiService) => void;

export function openService(
  app: App,
  ai: AiSettings,
  service: AiService,
  connected?: Connected,
  /** Whether the owner chooses a model of it next. Otherwise the first service starts answering. */
  chooses = connected !== undefined,
): void {
  const screen =
    service.kind === "chatgpt"
      ? new ChatGptScreen(app, ai, connected)
      : service.kind === "claude-code"
        ? new ClaudeCodeScreen(app, ai, connected)
        : new KeyScreen(app, ai, service.id, chooses, connected);
  app.nav.push(screen);
}

/**
 * The shortest way to answers, for a library that has none yet.
 *
 * @param other Leads to the other services, on a page that does not list them itself.
 */
export function chatGptInvitation(app: App, ai: AiSettings, other?: () => void): UiNode {
  return ui.card(
    { name: "chatgpt-invitation", padded: true },
    ui.stack(
      {},
      ui.stack(
        { direction: "horizontal", align: "center" },
        ui.icon({ icon: ai.icon("openai"), size: 40 }),
        ui.stack(
          { gap: "none" },
          ui.text({ style: "heading", text: "Get answers with ChatGPT" }),
          ui.text({ tone: "secondary", text: "Use your ChatGPT account. No API key needed." }),
        ),
      ),
      ui.text({
        text: "When you ask a question, Omnesis sends it and relevant information from your library to ChatGPT.",
      }),
      ui.stack(
        { direction: "horizontal", wrap: true },
        ui.button({
          name: "ai-hero-sign-in",
          title: "Sign In with ChatGPT",
          style: "suggested",
          onActivate: () => app.nav.push(new ChatGptScreen(app, ai, undefined, true)),
        }),
        other && ui.button({ name: "ai-hero-other", title: "Other Options", onActivate: other }),
      ),
    ),
  );
}

/** That a service is connected, what it does for the owner’s questions now, and the way to change that. */
function connectedCard(
  name: string,
  title: string,
  state: {
    readonly model: string | undefined;
    readonly silent: boolean;
    /** What to say while another model answers, or none. */
    readonly idle?: string;
  },
  actions?: Children,
): UiNode {
  const message = state.model === undefined ? state.idle : `Answering with ${state.model}.`;
  return state.silent
    ? ui.statusCard({
        name,
        kind: "attention",
        title: `${title}, but it isn’t responding`,
        message: "Check that the service is available.",
        actions,
      })
    : ui.statusCard({
        name,
        kind: "ready",
        title,
        ...(message === undefined ? {} : { message }),
        actions,
      });
}

/** Opens the models of one service for answers. */
const answersButton = (
  app: App,
  ai: AiSettings,
  name: string,
  service: string | undefined,
  model: string | undefined,
): UiNode =>
  ui.button({
    name,
    ...(model === undefined
      ? { title: "Use for Answers", style: "suggested" }
      : { title: "Change Model…" }),
    onActivate: () => app.nav.push(new CapabilityScreen(app, ai, "agent", service)),
  });

/**
 * Asks before the library reaches a service outside its own computer, which even trying a key does.
 * Resolves to whether that needs a new permission, or to undefined when the owner declined.
 */
async function askToReach(
  app: App,
  ai: AiSettings,
  name: string,
  address: string | null | undefined,
): Promise<boolean | undefined> {
  if (!ai.needsPermission({ onHost: isOnHost(address) })) return false;
  const agreed = await app.nav.confirm({
    name: "ai-connect-confirm",
    title: `Let your library use ${name}?`,
    message: `${name} is outside your library’s computer. It receives what a task needs once you choose one of its models. Other models you chose outside your library’s computer may also receive information.`,
    action: "Allow and Connect",
  });
  return agreed ? true : undefined;
}

/** Every service that can be connected, and a server of the owner's own. */
export class AiServicesScreen extends Screen {
  #query = "";

  constructor(
    private readonly app: App,
    private readonly ai: AiSettings,
    /** Called when one connects, by a page that then goes on with it. */
    private readonly connected?: Connected,
  ) {
    super();
    this.own(ai.subscribe(() => this.changed()));
  }

  render(): UiNode {
    const overview = this.ai.overview;
    const query = this.#query.trim().toLowerCase();
    const all = overview ? aiServices(overview, this.ai.credentials) : [];
    const services = all.filter(
      ({ name, connected }) => !connected && name.toLowerCase().includes(query),
    );
    return ui.page(
      {
        title: all.some(({ connected }) => connected)
          ? "More AI services"
          : "Connect an AI service",
        subtitle: "Use a service you have an account with, or a server of your own.",
      },
      overview
        ? [
            ui.searchField({
              name: "ai-services-search",
              value: this.#query,
              placeholder: "Find a service",
              onChange: (value) => {
                this.#query = value;
                this.changed();
              },
            }),
            services.length === 0 &&
              ui.empty({
                title: `No service matches “${this.#query.trim()}”`,
                symbol: "search",
              }),
            ui.group(
              {},
              services.map((service) =>
                ui.row({
                  name: `ai-provider-${service.id}`,
                  title: service.name,
                  subtitle: service.detail,
                  icon: serviceIcon(this.ai, service),
                  trailing: service.confidential && privateMark(),
                  onActivate: () =>
                    openService(
                      this.app,
                      this.ai,
                      service,
                      (done) => this.#finish(done),
                      this.connected !== undefined,
                    ),
                }),
              ),
              ui.row({
                name: "ai-provider-server",
                title: "Another server",
                subtitle: "Any server that speaks the OpenAI format, such as one you run yourself.",
                icon: { symbol: "server" },
                onActivate: () =>
                  this.app.nav.push(
                    new ServerScreen(this.app, this.ai, (done) => this.#finish(done)),
                  ),
              }),
            ),
          ]
        : this.ai.failed
          ? unavailable("ai-unavailable", "AI services aren’t available right now.")
          : ui.skeleton({ shape: "rows", count: 8 }),
    );
  }

  #finish(service: AiService): void {
    if (this.connected) this.connected(service);
    this.app.nav.leave(this);
  }
}

/** Says what happened to a key that was sent, without the key. */
function outcomeProblem(outcome: ConnectOutcome, name: string): string | undefined {
  if (outcome === "refused") return `${name} didn’t accept that key. Check it and try again.`;
  if (outcome === "unreachable")
    return `${name} didn’t answer. Check that it is available, then try again.`;
  return undefined;
}

/**
 * A field for a secret. What the owner types lives here only until it is sent: taking it empties
 * the field, and so does leaving the page.
 */
class SecretField {
  #values = new Map<string, string>();

  constructor(private readonly changed: () => void) {}

  get(name: string): string {
    return this.#values.get(name) ?? "";
  }

  set(name: string, value: string): void {
    this.#values.set(name, value);
    this.changed();
  }

  take(): Readonly<Record<string, string>> {
    const values = Object.fromEntries([...this.#values].map(([name, text]) => [name, text.trim()]));
    this.clear();
    return values;
  }

  clear(): void {
    this.#values.clear();
    this.changed();
  }
}

interface KeyField {
  readonly name: string;
  readonly label: string;
  readonly placeholder?: string | undefined;
  readonly pattern?: string | undefined;
}

/** Connecting a service with a key, and what can be done with one that is connected. */
class KeyScreen extends Screen {
  readonly #app: App;
  readonly #ai: AiSettings;
  readonly #id: string;
  readonly #chooses: boolean;
  readonly #done: Connected | undefined;
  readonly #work = this.adopt(new Work());
  readonly #secret = new SecretField(() => this.changed());
  #replacing = false;
  #error: string | undefined;

  constructor(app: App, ai: AiSettings, id: string, chooses: boolean, done?: Connected) {
    super();
    this.#app = app;
    this.#ai = ai;
    this.#id = id;
    this.#chooses = chooses;
    this.#done = done;
    this.own(ai.subscribe(() => this.changed()));
    this.own(() => this.#secret.clear());
  }

  get #service(): AiService | undefined {
    const { overview, credentials } = this.#ai;
    return (
      overview &&
      (aiServices(overview, credentials).find(({ id }) => id === this.#id) ??
        serviceOf(this.#id, overview))
    );
  }

  get #credential(): ModelCredential | undefined {
    return this.#ai.credentials.find(({ fileKey }) => `credential-${fileKey}` === this.#id);
  }

  /** The provider's own id, for the names of the controls about it. */
  get #key(): string {
    return this.#id.slice(this.#id.indexOf("-") + 1);
  }

  get #preset(): Preset | undefined {
    const { overview } = this.#ai;
    return overview && knownPresets(overview).find(({ id }) => `preset-${id}` === this.#id);
  }

  get #backend(): string | undefined {
    const { overview } = this.#ai;
    if (this.#id.startsWith("custom-")) return this.#id.slice("custom-".length);
    const preset = this.#preset;
    return preset && overview ? backendOf(preset, overview) : undefined;
  }

  get #fields(): readonly KeyField[] {
    return (
      this.#credential?.spec.fields.map((field) => ({
        name: field.name,
        label: field.label,
        placeholder: field.placeholder ?? "Paste your key",
        pattern: field.pattern ?? undefined,
      })) ?? [{ name: "apiKey", label: "API key", placeholder: "Paste your key" }]
    );
  }

  render(): UiNode {
    const service = this.#service;
    if (!service) {
      return ui.page(
        { title: "AI service" },
        unavailable("service-unavailable", "This service isn’t connected any more."),
      );
    }
    const typing = !service.connected || this.#replacing;
    return ui.page(
      {
        title: service.connected ? service.name : `Connect ${service.name}`,
        icon: serviceIcon(this.#ai, service),
        ...(service.connected && isOnHost(this.#address)
          ? {}
          : {
              subtitle: `When you choose one of its models, ${service.name} receives what each task needs and may charge for use.`,
            }),
        actions:
          !typing &&
          ui.menuButton({
            name: `ai-provider-actions-${this.#key}`,
            title: `More actions for ${service.name}`,
            symbol: "more",
            iconOnly: true,
            style: "flat",
            busy: this.#work.is("remove"),
            items: [
              { id: "replace", title: "Replace the Key…", symbol: "key" },
              {
                id: "remove",
                title: `Remove ${service.name}…`,
                symbol: "delete",
                destructive: true,
                sectionStart: true,
              },
            ],
            onChoose: (choice) => {
              if (choice === "remove") return void this.#remove(service);
              this.#replacing = true;
              this.changed();
            },
          }),
      },
      this.#work.card(),
      service.confidential && privateExplanation("service-private"),
      typing ? this.#form(service) : this.#connected(service),
    );
  }

  #form(service: AiService): Children {
    const busy = this.#work.is("save");
    const ready = this.#fields.every(({ name }) => this.#secret.get(name).trim() !== "");
    const page = this.#credential?.spec.wizard?.steps?.find(({ url }) => url && isSecureUrl(url));
    return [
      ui.group(
        this.#replacing ? { title: "Replace the key" } : {},
        this.#fields.map((field, index) =>
          ui.textRow({
            name: `model-credential-${this.#key}-${field.name}`,
            label: field.label,
            input: "secret",
            value: this.#secret.get(field.name),
            ...(field.placeholder ? { placeholder: field.placeholder } : {}),
            ...(index === 0 && this.#error ? { error: this.#error } : {}),
            focus: index === 0,
            disabled: busy,
            onChange: (value) => {
              this.#error = undefined;
              this.#secret.set(field.name, value);
            },
            onSubmit: () => void this.#save(service),
          }),
        ),
      ),
      ui.stack(
        { direction: "horizontal" },
        ui.button({
          name: `model-credential-save-${this.#key}`,
          title: this.#replacing ? "Save Key" : "Connect",
          style: "suggested",
          isDefault: true,
          busy,
          disabled: !ready,
          onActivate: () => void this.#save(service),
        }),
        this.#replacing &&
          ui.button({
            name: `model-credential-cancel-${this.#key}`,
            title: "Cancel",
            onActivate: () => {
              this.#replacing = false;
              this.#error = undefined;
              this.#secret.clear();
            },
          }),
        page?.url &&
          ui.button({
            name: "service-get-key",
            title: "Get a key",
            style: "link",
            symbol: "external",
            onActivate: () => this.#app.run(this.#app.call("openUrl", { url: page.url! })),
          }),
      ),
    ];
  }

  #connected(service: AiService): UiNode {
    const key = this.#credential ? this.#credential.providerType : this.#backend;
    const model = key && answeringModel(key, this.#ai.overview!);
    return connectedCard(
      `ai-connected-${this.#key}`,
      `${service.name} is connected`,
      { model, silent: service.silent },
      service.works.includes("agent") &&
        answersButton(this.#app, this.#ai, `ai-key-model-${this.#key}`, key, model),
    );
  }

  async #save(service: AiService): Promise<void> {
    if (this.#work.busy) return;
    const bad = this.#fields.find(({ name, pattern }) => {
      const value = this.#secret.get(name).trim();
      return value !== "" && pattern !== undefined && !matches(pattern, value);
    });
    if (bad) {
      this.#error = `That doesn’t look like a ${service.name} key. Check that you copied all of it.`;
      this.changed();
      return;
    }
    if (this.#fields.some(({ name }) => this.#secret.get(name).length > LONGEST_KEY)) {
      this.#error = "That key is too long. Check that you copied only the key.";
      this.changed();
      return;
    }
    if (this.#fields.some(({ name }) => this.#secret.get(name).trim() === "")) return;
    // A provider's own key is only kept, while a service is asked whether it accepts it.
    const allow = this.#credential
      ? false
      : await askToReach(this.#app, this.#ai, service.name, this.#address);
    if (allow === undefined || this.disposed) return;
    await this.#send(service, this.#secret.take(), allow);
  }

  /** Where the library reaches this service. */
  get #address(): string | null | undefined {
    const backend = this.#backend;
    return (
      (backend && this.#ai.overview?.inference.backends[backend]?.url) || this.#preset?.defaultUrl
    );
  }

  async #send(
    service: AiService,
    fields: Readonly<Record<string, string>>,
    allow: boolean,
  ): Promise<void> {
    let refused: string | undefined;
    const sent = await this.#work.run(
      "save",
      `Omnesis couldn’t connect ${service.name}. Try again.`,
      async () => {
        const credential = this.#credential;
        if (credential) {
          await this.#ai.saveCredential(credential, fields);
          if (!this.#credential?.configured) throw new Error("The key was not saved.");
          return;
        }
        refused = outcomeProblem(await this.#connect(fields.apiKey ?? "", allow), service.name);
      },
      { secret: true },
    );
    if (!sent) return;
    if (refused !== undefined) {
      this.#error = refused;
      this.changed();
      return;
    }
    const replaced = this.#replacing;
    const key = this.#credential ? this.#credential.providerType : this.#backend;
    if (!replaced && !this.#chooses && key && service.works.includes("agent")) {
      // The service stays connected without it, and its card offers the choice.
      await this.#ai.answerWith(key).catch(() => undefined);
    }
    this.#replacing = false;
    this.changed();
    this.#app.run(this.#app.call("toast", { text: `${service.name} is connected.` }));
    const connected = this.#service;
    if (!replaced && this.#done && connected) this.#done(connected);
    if (!replaced && this.#done) this.#app.nav.leave(this);
  }

  #connect(key: string, allow: boolean): Promise<ConnectOutcome> {
    const preset = this.#preset;
    if (preset) return this.#ai.connectPreset(preset, key, allow);
    return this.#ai.replaceKey(this.#backend!, key, allow);
  }

  async #remove(service: AiService): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: `ai-remove-confirm-${this.#key}`,
      title: `Remove ${service.name}?`,
      message: `Omnesis forgets the key. Anything that used ${service.name} stops until you choose another model.`,
      action: "Remove",
      destructive: true,
    });
    if (!agreed) return;
    const removed = await this.#work.run(
      "remove",
      `Omnesis couldn’t remove ${service.name}. Try again.`,
      () => {
        const credential = this.#credential;
        return credential
          ? this.#ai.removeCredential(credential)
          : this.#ai.removeBackend(this.#backend!);
      },
    );
    if (removed) this.#app.nav.leave(this);
  }
}

/** A pattern from the library that this program can’t read refuses nothing. */
function matches(pattern: string, value: string): boolean {
  try {
    return new RegExp(pattern, "u").test(value);
  } catch {
    return true;
  }
}

/** A server of the owner's own. */
export class ServerScreen extends Screen {
  readonly #app: App;
  readonly #ai: AiSettings;
  readonly #done: Connected;
  readonly #work = this.adopt(new Work());
  readonly #secret = new SecretField(() => this.changed());
  #name = "";
  #address = "";
  #errors: { name?: string | undefined; address?: string | undefined; key?: string | undefined } =
    {};

  constructor(
    app: App,
    ai: AiSettings,
    done: Connected,
    /** What the owner most likely types, to change where it differs. */
    { name = "", address = "" } = {},
  ) {
    super();
    this.#app = app;
    this.#ai = ai;
    this.#done = done;
    this.#name = name;
    this.#address = address;
    this.own(() => this.#secret.clear());
  }

  render(): UiNode {
    const busy = this.#work.is("save");
    return ui.page(
      {
        title: "Connect another server",
        subtitle: "Your library’s computer must be able to reach it.",
        icon: { symbol: "server" },
      },
      this.#work.card(),
      ui.group(
        {},
        ui.textRow({
          name: "server-name",
          label: "Name",
          value: this.#name,
          placeholder: "home-server",
          disabled: busy,
          focus: true,
          error: this.#errors.name,
          onChange: (value) => {
            this.#name = value;
            this.#errors = { ...this.#errors, name: undefined };
            this.changed();
          },
        }),
        ui.textRow({
          name: "server-address",
          label: "Address",
          input: "url",
          value: this.#address,
          placeholder: "http://localhost:11434",
          disabled: busy,
          error: this.#errors.address,
          onChange: (value) => {
            this.#address = value;
            this.#errors = { ...this.#errors, address: undefined };
            this.changed();
          },
        }),
        ui.textRow({
          name: "server-key",
          label: "API key",
          help: "Leave empty if the server doesn’t need one.",
          input: "secret",
          value: this.#secret.get("apiKey"),
          disabled: busy,
          error: this.#errors.key,
          onChange: (value) => {
            this.#errors = { ...this.#errors, key: undefined };
            this.#secret.set("apiKey", value);
          },
          onSubmit: () => void this.#save(),
        }),
      ),
      ui.button({
        name: "server-save",
        title: "Connect",
        style: "suggested",
        isDefault: true,
        busy,
        disabled: this.#name.trim() === "" || this.#address.trim() === "",
        onActivate: () => void this.#save(),
      }),
    );
  }

  async #save(): Promise<void> {
    const overview = this.#ai.overview;
    if (!overview || this.#work.busy) return;
    const name = this.#name.trim();
    const address = this.#address.trim();
    this.#errors = {
      name: serverNameProblem(name, overview),
      address: serverAddressProblem(address),
    };
    this.changed();
    if (this.#errors.name || this.#errors.address) return;
    const allow = await askToReach(this.#app, this.#ai, name, address);
    if (allow === undefined || this.disposed) return;
    const key = this.#secret.take().apiKey ?? "";
    let outcome: ConnectOutcome | undefined;
    const sent = await this.#work.run(
      "save",
      "Omnesis couldn’t connect this server. Try again.",
      async () => (outcome = await this.#ai.connectServer(name, address, key, allow)),
      { secret: true },
    );
    if (!sent || outcome === undefined) return;
    if (outcome !== "connected") {
      this.#errors =
        outcome === "refused"
          ? { key: outcomeProblem(outcome, name) }
          : {
              address: `Your library’s computer couldn’t use this address. Check it, and that the server is running.`,
            };
      this.changed();
      return;
    }
    const service = aiServices(this.#ai.overview!, this.#ai.credentials).find(
      ({ id }) => id === `custom-${name}`,
    );
    if (service) this.#done(service);
    this.#app.nav.leave(this);
  }
}

/** Signing in to ChatGPT with a code, on this computer or any other. */
class ChatGptScreen extends Screen {
  readonly #app: App;
  readonly #ai: AiSettings;
  readonly #done: Connected | undefined;
  readonly #work = this.adopt(new Work());
  #flow: LoginFlow | undefined;
  #timer: NodeJS.Timeout | undefined;
  /** Why the last sign-in came to nothing. */
  #ended: string | undefined;

  /** @param start Signs in at once, for an owner who already asked for it. */
  constructor(app: App, ai: AiSettings, done?: Connected, start = false) {
    super();
    this.#app = app;
    this.#ai = ai;
    this.#done = done;
    if (start) void this.#start();
    this.own(ai.subscribe(() => this.changed()));
    this.own(() => {
      clearTimeout(this.#timer);
      // Leaving the page ends a sign-in that nobody would finish.
      if (this.#flow) void ai.cancelChatGptSignIn().catch(() => {});
    });
  }

  render(): UiNode {
    const codex = this.#ai.overview?.inference.codex;
    const signedIn = codex?.loggedIn === true;
    return ui.page(
      {
        title: signedIn ? "ChatGPT" : "Sign in with ChatGPT",
        subtitle:
          "Use the ChatGPT plan you already have. ChatGPT receives what Omnesis needs to answer each question.",
        icon: this.#ai.icon("openai"),
        actions:
          signedIn &&
          ui.menuButton({
            name: "chatgpt-actions",
            title: "More actions for ChatGPT",
            symbol: "more",
            iconOnly: true,
            style: "flat",
            busy: this.#work.is("sign-out"),
            items: [
              {
                id: "sign-out",
                title: "Sign Out of ChatGPT…",
                symbol: "disconnect",
                destructive: true,
              },
            ],
            onChoose: () => void this.#signOut(),
          }),
      },
      this.#work.card(),
      !signedIn &&
        this.#ended !== undefined &&
        ui.statusCard({
          name: "chatgpt-ended",
          kind: "attention",
          title: "Sign-in didn’t finish",
          message: this.#ended,
        }),
      codex?.runtime?.supported === false
        ? ui.statusCard({
            name: "chatgpt-unsupported",
            kind: "attention",
            title: "ChatGPT needs an update on your library’s computer",
            message: "Open the web portal in Settings, then update it under Models.",
          })
        : signedIn
          ? this.#signedIn()
          : this.#work.is("finish")
            ? this.#finishing()
            : this.#flow
              ? this.#waiting(this.#flow)
              : ui.button({
                  name: "chatgpt-sign-in",
                  title: "Sign In",
                  style: "suggested",
                  isDefault: true,
                  busy: this.#work.is("start"),
                  onActivate: () => void this.#start(),
                }),
    );
  }

  #waiting(flow: LoginFlow): Children {
    return [
      ui.statusCard({
        name: "chatgpt-waiting",
        kind: "working",
        title: "Waiting for you to sign in…",
        message: "Finish in your browser. This page updates by itself.",
        actions: [
          ui.button({
            name: "chatgpt-open-page",
            title: "Open the Page Again",
            symbol: "external",
            onActivate: () => this.#openPage(),
          }),
          ui.button({
            name: "chatgpt-cancel",
            title: "Cancel",
            onActivate: () => void this.#cancel(),
          }),
        ],
      }),
      flow.userCode
        ? ui.code({
            name: "chatgpt-code",
            label: "Enter this code on the ChatGPT page",
            text: flow.userCode,
            compare: true,
            copyable: true,
            copyTitle: "Copy Code",
            onCopy: () =>
              this.#app.run(this.#app.call("copyText", { text: flow.userCode!, sensitive: true })),
          })
        : undefined,
    ];
  }

  /** ChatGPT said yes; the library is about to start using it. */
  #finishing(): UiNode {
    return ui.statusCard({
      name: "chatgpt-finishing",
      kind: "working",
      title: "Finishing your sign-in…",
      message: "Omnesis is getting ChatGPT ready to answer.",
    });
  }

  #signedIn(): UiNode {
    const overview = this.#ai.overview!;
    const model = answeringModel("codex", overview);
    const able = chatGptModels(overview).length > 0;
    const { agent } = overview.assignmentDisplays;
    return able
      ? connectedCard(
          "chatgpt-connected",
          "Signed in to ChatGPT",
          {
            model,
            silent: overview.inference.codex?.status === "unreachable",
            idle: agent?.configured
              ? `Your chosen answer model is still ${plainName(agent.modelName)}.`
              : "ChatGPT is ready to use.",
          },
          answersButton(this.#app, this.#ai, "chatgpt-use-for-answers", "codex", model),
        )
      : ui.statusCard({
          name: "chatgpt-connected",
          kind: "attention",
          title: "Signed in to ChatGPT",
          message: "No ChatGPT model is available for answers right now.",
        });
  }

  async #start(): Promise<void> {
    this.#ended = undefined;
    await this.#work.run(
      "start",
      "Omnesis couldn’t start the ChatGPT sign-in. Try again.",
      async () => {
        const flow = await this.#ai.startChatGptSignIn();
        if (this.disposed) {
          await this.#ai.cancelChatGptSignIn();
          return;
        }
        if (!flow.verificationUri || !isSecureUrl(flow.verificationUri)) {
          throw new Error("Omnesis received an invalid sign-in page.");
        }
        this.#flow = flow;
        this.#openPage();
        this.#watch();
      },
    );
  }

  #openPage(): void {
    const url = this.#flow?.verificationUri;
    if (url) this.#app.run(this.#app.call("openUrl", { url }));
  }

  #watch(): void {
    this.#timer = setTimeout(() => void this.#poll(), SIGN_IN_POLL_MS);
  }

  async #poll(): Promise<void> {
    const expected = this.#flow;
    if (!expected) return;
    let flow: LoginFlow | undefined;
    try {
      flow = await this.#ai.chatGptSignIn();
    } catch {
      // The next check says whether the sign-in went on without an answer to this one.
      if (!this.disposed && this.#flow === expected) this.#watch();
      return;
    }
    if (this.disposed || this.#flow !== expected) return;
    if (flow && flow.id !== expected.id) {
      this.#flow = undefined;
      this.#ended = `Another sign-in started. Start again to connect ${this.#app.words.thisComputer}.`;
      this.changed();
      // The other sign-in may be the one that connects ChatGPT.
      void this.#ai.load();
      return;
    }
    if (flow?.status === "pending") {
      this.#watch();
      return;
    }
    this.#flow = undefined;
    if (flow?.status !== "complete") {
      this.#ended = "It was cancelled or took too long. Try again.";
      this.changed();
      return;
    }
    this.#app.run(this.#app.call("presentWindow", {}));
    const finished = await this.#work.run(
      "finish",
      "Omnesis couldn’t start using ChatGPT. Choose a model for answers to try again.",
      () => this.#ai.finishChatGptSignIn(),
    );
    if (!finished || !this.#done) return;
    const service = aiServices(this.#ai.overview!, this.#ai.credentials).find(
      ({ kind }) => kind === "chatgpt",
    );
    if (service) this.#done(service);
    this.#app.nav.leave(this);
  }

  async #cancel(): Promise<void> {
    clearTimeout(this.#timer);
    this.#flow = undefined;
    this.changed();
    // The library ends an abandoned sign-in by itself, so a failure here changes nothing.
    await this.#ai.cancelChatGptSignIn().catch(() => {});
  }

  async #signOut(): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "chatgpt-sign-out-confirm",
      title: "Sign out of ChatGPT?",
      message:
        "Anything that uses ChatGPT stops until you sign in again or choose another model. ChatGPT on your other apps stays signed in.",
      action: "Sign Out",
      destructive: true,
    });
    if (!agreed) return;
    await this.#work.run("sign-out", "Omnesis couldn’t sign out of ChatGPT. Try again.", () =>
      this.#ai.signOutOfChatGpt(),
    );
  }
}

/** Claude Code signs in on the library's own computer; this page says how and checks it. */
class ClaudeCodeScreen extends Screen {
  readonly #work = this.adopt(new Work());
  #checked = false;

  constructor(
    private readonly app: App,
    private readonly ai: AiSettings,
    private readonly done?: Connected,
  ) {
    super();
    this.own(ai.subscribe(() => this.changed()));
  }

  render(): UiNode {
    const { overview } = this.ai;
    const status = overview?.inference.claudeCode;
    const signedIn = status?.loggedIn === true;
    const model = overview && answeringModel("claude-code", overview);
    const step = (name: string, label: string, text: string): UiNode =>
      ui.code({
        name,
        label,
        text,
        copyable: true,
        copyTitle: "Copy Command",
        onCopy: () => this.app.run(this.app.call("copyText", { text })),
      });
    return ui.page(
      {
        title: "Claude Code",
        icon: this.ai.icon("anthropic"),
        ...(signedIn
          ? {}
          : { subtitle: "Use the Claude plan you already have, through Claude Code." }),
      },
      this.#work.card(),
      signedIn
        ? [
            connectedCard(
              "claude-code-connected",
              "Signed in on your library’s computer",
              { model, silent: status.status === "unreachable" },
              answersButton(this.app, this.ai, "claude-code-use-for-answers", "claude-code", model),
            ),
          ]
        : [
            this.#checked &&
              ui.statusCard({
                name: "claude-code-not-yet",
                kind: "attention",
                title: "Claude Code isn’t signed in there yet",
                message: status?.installed
                  ? "Run the command below on your library’s computer, then check again."
                  : "Install Claude Code on your library’s computer and sign in, then check again.",
              }),
            !status?.installed &&
              ui.row({
                name: "claude-code-install",
                title: "Install Claude Code on your library’s computer",
                icon: { symbol: "download" },
                external: true,
                onActivate: () =>
                  this.app.run(this.app.call("openUrl", { url: "https://claude.com/claude-code" })),
              }),
            status?.installed && status.runtime?.supported === false
              ? step(
                  "claude-code-update",
                  "Update Claude Code: run this on your library’s computer",
                  "claude update",
                )
              : step(
                  "claude-code-sign-in",
                  "Sign in: run this on your library’s computer",
                  "claude auth login",
                ),
            ui.button({
              name: "claude-code-check",
              title: "Check Again",
              style: "suggested",
              busy: this.#work.is("check"),
              onActivate: () => void this.#check(),
            }),
          ],
    );
  }

  async #check(): Promise<void> {
    this.#checked = false;
    const checked = await this.#work.run(
      "check",
      "Omnesis couldn’t check Claude Code. Try again.",
      () => this.ai.checkClaudeCode(),
    );
    if (!checked) return;
    const service = aiServices(this.ai.overview!, this.ai.credentials).find(
      ({ kind }) => kind === "claude-code",
    );
    if (!service?.connected) {
      this.#checked = true;
      this.changed();
    } else if (this.done) {
      this.done(service);
      this.app.nav.leave(this);
    }
  }
}
