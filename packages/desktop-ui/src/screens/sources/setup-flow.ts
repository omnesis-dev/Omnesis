// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { isAbort, pathPart, query } from "../../library/api.js";
import {
  memberParamNames,
  type SettingField,
  type SourceDescriptor,
  type SourceParam,
} from "../../library/descriptors.js";
import { OwnerError, plainFailure } from "../../app/plain-failure.js";
import { sourceRow, type DeviceRow, type Library, type SourceRow } from "../../library/library.js";
import { Model } from "../../runtime/model.js";
import { AccessCheck } from "./access.js";
import {
  CredentialsStep,
  NeedsOmnesisAccount,
  publicOrigin,
  type CredentialValues,
} from "./credentials.js";
import { spokenError } from "./health.js";
import { canCollect, deviceName, thisCollector } from "./identity.js";
import { sourcePolicy } from "./policy.js";
import { fieldInSentence, matches, settingProblem } from "./settings-editing.js";
import { SignIn, SignInFailure, type SignInResult } from "./sign-in.js";
import type { App } from "../../app/app.js";

/** Why a source that is already in the library is set up again. */
export interface SetupTarget {
  readonly source: SourceRow;
  readonly purpose: "signIn" | "move" | "join";
  readonly deviceId: string;
}

export type Recovery = "retry" | "finish" | "credentials" | "reenter" | "account";

/** What came of a setup, by the accounts it was about. */
export interface Outcome {
  /** New in the library. */
  readonly added: readonly string[];
  /** In the library before, and collected with a new sign-in from here on. */
  readonly renewed: readonly string[];
  /** Something set up stays paused. */
  readonly paused: boolean;
}

export type SetupStage =
  | { readonly kind: "form" }
  | { readonly kind: "working"; readonly label: string }
  | { readonly kind: "access"; readonly step: AccessCheck }
  | { readonly kind: "credentials"; readonly step: CredentialsStep }
  | { readonly kind: "signIn"; readonly step: SignIn }
  | { readonly kind: "accounts"; readonly accounts: readonly string[] }
  | { readonly kind: "move"; readonly source: SourceRow }
  | { readonly kind: "done"; readonly outcome: Outcome }
  /** The owner turned the request down at the provider. */
  | { readonly kind: "cancelled"; readonly message: string }
  | {
      readonly kind: "failed";
      readonly title: string;
      readonly message: string;
      readonly offers: readonly Recovery[];
    };

const FALLBACK =
  "Omnesis couldn’t finish connecting this source. Check that the computer collecting it is on, then try again.";
const OTHER_ACCOUNT =
  "You signed in to a different account. Sign in to the one this source collects.";
const OTHER_FOLDER =
  "Omnesis knows this source by the place of its folder. Keep the folder at the same path as before, or add this one as a new source.";
const ADDING = "Adding it to your library…";
const SHARED = ["handoff", "replicated", "partitioned"];

const validated = z.object({ valid: z.boolean(), error: z.string().nullish() });
const discovered = z.object({ accounts: z.array(z.string()) });
const held = z.looseObject({ source: sourceRow, revision: z.string() });
const credentialList = z.object({
  items: z.array(
    z.looseObject({
      fileKey: z.string(),
      configured: z.boolean(),
      brokeredAccounts: z.array(z.string()).nullish(),
    }),
  ),
});

/** A failure that the accounts signed in to cannot get past, so signing in starts over. */
class SignInAgain extends OwnerError {}

/** A sign-in that worked, kept until what follows it does too. */
interface SignedIn {
  readonly descriptor: SourceDescriptor;
  readonly accounts: readonly string[];
}

/** What the owner typed before leaving, kept while the library is open. Never a secret. */
interface Draft {
  readonly shared: ReadonlyMap<string, string>;
  readonly own: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly settings: ReadonlyMap<string, string | boolean>;
}
const drafts = new WeakMap<Library, Map<string, Draft>>();

type Values = Readonly<Record<string, string>>;
/** What the owner decided on a page that stopped the setup. */
type Decision = { readonly accounts: readonly string[] } | "another" | "move";

/** A setting the owner can choose while adding, with where it belongs. */
export interface AddTimeSetting {
  readonly field: SettingField;
  readonly omnesis: boolean;
}

/**
 * Setting up one kind of source: what to collect and where, access, the provider's key, signing
 * in, and finally adding, joining or moving it. Each question replaces the one before, and
 * leaving the page abandons whatever was under way.
 */
export class SetupFlow extends Model {
  readonly #app: App;
  /** The library this began in, which it also ends in. */
  readonly #library: Library;
  readonly type: string;
  readonly target: SetupTarget | undefined;
  #deviceId: string | undefined;
  #descriptor: SourceDescriptor | undefined;
  readonly #shared = new Map<string, string>();
  /** A folder belongs to one computer, so another computer starts with its own. */
  readonly #own = new Map<string, Map<string, string>>();
  readonly #settings = new Map<string, string | boolean>();
  #errors = new Map<string, string>();
  #stage: SetupStage = { kind: "form" };
  #child: { dispose: () => void } | undefined;
  #busy = false;
  #started = false;
  #formFailure: string | undefined;
  #needsAccount = false;
  #notices: SignInResult["notices"] = [];
  #stop = new AbortController();
  #decide: ((decision: Decision) => void) | undefined;
  /** Kept until the account it belongs to is added. */
  #accountKey: CredentialValues | undefined;
  #signedIn: SignedIn | undefined;
  #retryAt = 0;

  constructor(app: App, type: string, target?: SetupTarget) {
    super();
    this.#app = app;
    this.#library = app.library;
    this.type = type;
    this.target = target;
    this.#deviceId = target?.deviceId;
    if (!target) this.#resume();
    this.own(() => this.#abandon());
    if (target?.purpose === "signIn") void this.#run({});
    else this.follow();
  }

  get stage(): SetupStage {
    return this.#stage;
  }

  /** The form is being checked. */
  get busy(): boolean {
    return this.#busy;
  }

  get formFailure(): string | undefined {
    return this.#formFailure;
  }

  /** Nothing helps until the owner's Omnesis account is connected. */
  get needsAccount(): boolean {
    return this.#needsAccount;
  }

  get notices(): SignInResult["notices"] {
    return this.#notices;
  }

  /** What the chosen computer offers, or what any computer does until one is chosen. */
  get descriptor(): SourceDescriptor | undefined {
    return this.#descriptor ?? this.#library.descriptors.get(this.type);
  }

  get deviceId(): string | undefined {
    return this.#deviceId;
  }

  /** The computers that can collect it now. This one comes first. */
  get hosts(): readonly DeviceRow[] {
    const library = this.#library;
    const offered = new Set(library.descriptors.get(this.type)?.devices?.map(({ id }) => id));
    const local = thisCollector(this.#app);
    return (library.devices ?? [])
      .filter((device) => offered.has(device.id) && canCollect(device) && device.online !== false)
      .toSorted((a, b) => Number(b.id === local) - Number(a.id === local));
  }

  /** A computer just set up is listed a moment before it says which settings it can apply. */
  get unknownComputer(): boolean {
    const device = this.#library.devices?.find(({ id }) => id === this.#deviceId);
    return this.target === undefined && device?.protocolVersion === null;
  }

  /** Goes on as far as possible without the owner once the library said what there is. */
  follow(): void {
    if (this.#deviceId === undefined) this.#deviceId = this.hosts[0]?.id;
    const asksNothing = this.descriptor !== undefined && this.params.length === 0;
    if (this.target?.purpose === "join" && asksNothing && !this.#started) void this.#run({});
  }

  chooseHost(id: string): void {
    if (this.target || this.#busy) return;
    this.#deviceId = id;
    this.#descriptor = undefined;
    this.#errors.clear();
    this.#formFailure = undefined;
    this.changed();
  }

  value(name: string): string {
    return this.#place(name).get(name) ?? "";
  }

  setValue(name: string, value: string): void {
    this.#place(name).set(name, value);
    this.#errors.delete(name);
    this.changed();
  }

  setting(field: SettingField): string | boolean {
    return this.#settings.get(field.name) ?? "";
  }

  setSetting(name: string, value: string | boolean): void {
    if (value === "") this.#settings.delete(name);
    else this.#settings.set(name, value);
    this.#errors.delete(name);
    this.changed();
  }

  error(name: string): string | undefined {
    return this.#errors.get(name);
  }

  /** What the form asks. Joining asks only for what the new computer keeps for itself. */
  get params(): readonly SourceParam[] {
    const descriptor = this.descriptor;
    if (!descriptor || this.target?.purpose === "signIn") return [];
    const own = memberParamNames(descriptor);
    return (descriptor.params ?? []).filter(
      ({ name }) => this.target === undefined || own.has(name),
    );
  }

  /** Settings that apply before the first item is collected, where the computer supports it. */
  get addTimeSettings(): readonly AddTimeSetting[] {
    const descriptor = this.descriptor;
    const device = this.#library.devices?.find(({ id }) => id === this.#deviceId);
    if (this.target || !descriptor?.settings || !device?.capabilities?.sourceSettings) return [];
    const asked = new Set((descriptor.params ?? []).map(({ name }) => name));
    const own = descriptor.settings.filter(({ name }) => !asked.has(name));
    const taken = new Set(own.map(({ name }) => name));
    return [
      ...own.map((field) => ({ field, omnesis: false })),
      ...(descriptor.frameworkSettings ?? [])
        .filter(({ name }) => !taken.has(name))
        .map((field) => ({ field, omnesis: true })),
    ].filter(({ field }) => !field.readOnly);
  }

  connect(): void {
    if (!this.#busy) void this.#run({});
  }

  recover(how: Recovery): void {
    if (this.#retryAt > Date.now()) {
      const stage = this.#stage;
      if (stage.kind === "failed") {
        const message = "The provider asked to wait a little. Try again in a minute.";
        this.#show({ ...stage, message });
      }
      return;
    }
    void this.#run({
      another: how === "account",
      credentials: how === "credentials" || how === "reenter",
      ...(how === "finish" ? { signedIn: this.#signedIn } : {}),
    });
  }

  decide(decision: Decision): void {
    const decide = this.#decide;
    this.#decide = undefined;
    decide?.(decision);
  }

  /** Back to the form, abandoning what was under way. */
  startOver(): void {
    this.#abandon();
    this.#show({ kind: "form" });
  }

  #place(name: string): Map<string, string> {
    const descriptor = this.descriptor;
    if (!descriptor || !memberParamNames(descriptor).has(name)) return this.#shared;
    const device = this.#deviceId ?? "";
    let own = this.#own.get(device);
    if (!own) this.#own.set(device, (own = new Map()));
    return own;
  }

  /** Takes up the form as its owner left it. */
  #resume(): void {
    const draft = drafts.get(this.#library)?.get(this.type);
    if (draft) {
      for (const [name, value] of draft.shared) this.#shared.set(name, value);
      for (const [device, values] of draft.own) this.#own.set(device, new Map(values));
      for (const [name, value] of draft.settings) this.#settings.set(name, value);
    }
    this.own(() => this.#keep());
  }

  #keep(): void {
    const kept = drafts.get(this.#library) ?? new Map<string, Draft>();
    drafts.set(this.#library, kept);
    kept.delete(this.type);
    const { descriptor } = this;
    if (this.#stage.kind === "done" || !descriptor) return;
    const secret = new Set([
      ...(descriptor.params ?? []).filter(({ type }) => type === "secret").map(({ name }) => name),
      ...(descriptor.settings ?? [])
        .filter(({ kind }) => kind === "secret")
        .map(({ name }) => name),
    ]);
    const plain = <T>(values: ReadonlyMap<string, T>): Map<string, T> =>
      new Map([...values].filter(([name]) => !secret.has(name)));
    kept.set(this.type, {
      shared: plain(this.#shared),
      own: new Map([...this.#own].map(([device, values]) => [device, plain(values)])),
      settings: plain(this.#settings),
    });
  }

  #abandon(): void {
    this.#stop.abort();
    this.#decide = undefined;
    this.#child?.dispose();
    this.#child = undefined;
    this.#busy = false;
  }

  #show(stage: SetupStage): void {
    const child = "step" in stage ? stage.step : undefined;
    if (this.#child !== child) {
      this.#child?.dispose();
      this.#child = child;
      child?.subscribe(() => this.changed());
    }
    this.#stage = stage;
    this.changed();
  }

  /** Waits for a decision on the stage shown. */
  #ask<T extends Decision>(stage: SetupStage, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
      this.#decide = (decision) => resolve(decision as T);
      this.#show(stage);
    });
  }

  async #run(options: {
    another?: boolean;
    credentials?: boolean;
    /** Goes on after this sign-in instead of asking for another one. */
    signedIn?: SignedIn | undefined;
  }): Promise<void> {
    this.#abandon();
    const stop = (this.#stop = new AbortController());
    const { signal } = stop;
    const repairs = this.target?.purpose === "signIn";
    this.#busy = true;
    this.#started = true;
    this.#formFailure = undefined;
    this.#needsAccount = false;
    // The form stays in place while it is checked, so nothing the owner typed goes away.
    if (this.#stage.kind === "form" && !repairs) this.changed();
    else this.#show({ kind: "working", label: options.signedIn ? ADDING : "Getting ready…" });
    this.#signedIn = options.signedIn;
    try {
      let ready = options.signedIn;
      if (!ready) {
        const descriptor = await this.#bind(signal);
        if (!repairs) {
          if (!(await this.#validate(descriptor, signal))) {
            this.#busy = false;
            this.#show({ kind: "form" });
            return;
          }
          await this.#access(descriptor, signal, this.target?.source.accountId);
        }
        await this.#credentials(descriptor, signal, options);
        const known = await this.#knownAccounts(descriptor, signal, options.another === true);
        if (known.length > 0) ready = { descriptor, accounts: known };
        else if (descriptor.hasAuthFlow) {
          ready = { descriptor, accounts: await this.#signIn(descriptor, signal) };
          this.#signedIn = ready;
        } else ready = { descriptor, accounts: [await this.#onlyAccount(descriptor, signal)] };
      }
      const { descriptor, accounts } = ready;
      const outcome = repairs
        ? await this.#finishRepair(descriptor, accounts, signal)
        : await this.#add(descriptor, accounts, signal);
      this.#accountKey = undefined;
      this.#signedIn = undefined;
      // The library names the accounts it has.
      await this.#library.refresh();
      signal.throwIfAborted();
      this.#busy = false;
      this.#show({ kind: "done", outcome });
      void this.#library.health.refresh();
    } catch (error) {
      if (isAbort(error) || signal.aborted || this.disposed) return;
      this.#busy = false;
      this.#fail(error);
    }
  }

  #fail(error: unknown): void {
    const name = this.descriptor?.name ?? "this source";
    const message = spokenError(plainFailure(error, FALLBACK));
    const authenticates = this.descriptor?.hasAuthFlow === true;
    if (error instanceof SignInFailure) {
      this.#retryAt = 0;
      if (error.cancelled) {
        this.#show({ kind: "cancelled", message });
        return;
      }
      this.#retryAt = error.retryAt ?? 0;
      const credentials = this.descriptor?.credentials;
      const reenters = error.keyRefused && credentials;
      // An access key leads to the same account every time; signing in leads to the one chosen there.
      const ends = error.final || (error.otherAccount && credentials?.perAccount);
      this.#show({
        kind: "failed",
        title: "Sign-in didn’t finish",
        message,
        offers: reenters
          ? ["reenter"]
          : [
              ...(ends ? [] : (["retry"] as const)),
              ...(credentials ? (["credentials"] as const) : []),
              ...(this.target ? [] : (["account"] as const)),
            ],
      });
      return;
    }
    this.#needsAccount = error instanceof NeedsOmnesisAccount;
    if (this.#stage.kind === "form") {
      this.#formFailure = message;
      this.changed();
      return;
    }
    const signedIn = this.#signedIn !== undefined;
    if (error instanceof SignInAgain) this.#signedIn = undefined;
    const again = this.#signedIn ? "finish" : "retry";
    this.#show({
      kind: "failed",
      title: signedIn ? `Couldn’t finish connecting ${name}` : `Couldn’t connect ${name}`,
      message,
      offers: [
        again,
        ...(authenticates && !this.target && !this.#needsAccount ? (["account"] as const) : []),
      ],
    });
  }

  /** Reads what the chosen computer itself offers now. */
  async #bind(signal: AbortSignal): Promise<SourceDescriptor> {
    const library = this.#library;
    await library.refresh();
    signal.throwIfAborted();
    const id = this.#deviceId;
    const device = library.devices?.find((row) => row.id === id);
    if (id === undefined || !canCollect(device)) {
      throw new OwnerError(
        "The chosen computer can’t collect this source right now. Make sure it’s on and connected.",
      );
    }
    if (this.target?.purpose === "signIn") {
      const row = library.sources?.find(({ id }) => id === this.target?.source.id);
      if (
        library.failure ||
        !row ||
        row.type !== this.type ||
        row.accountId !== this.target.source.accountId ||
        !sourcePolicy(row, library.devices ?? []).eligible.includes(id)
      ) {
        throw new OwnerError(
          "Omnesis couldn’t confirm which computer collects this account. Check Sources and try again.",
        );
      }
    }
    const descriptor = await library.descriptors.forDevice(id, this.type);
    signal.throwIfAborted();
    if (!descriptor) {
      throw new OwnerError(`${deviceName(this.#app, id)} can’t collect this source.`);
    }
    this.#descriptor = descriptor;
    return descriptor;
  }

  get #params(): Values {
    return Object.fromEntries(this.params.map(({ name }) => [name, this.value(name).trim()]));
  }

  async #validate(descriptor: SourceDescriptor, signal: AbortSignal): Promise<boolean> {
    this.#errors = new Map();
    const remote: SourceParam[] = [];
    for (const param of this.params) {
      const value = this.value(param.name).trim();
      const label = fieldInSentence(param.label);
      if (value === "") {
        if (param.required) this.#errors.set(param.name, `Enter the ${label}.`);
        else if (param.validateWhenEmpty) remote.push(param);
      } else if (!matches(param.pattern, value)) {
        this.#errors.set(param.name, param.patternHint ?? `Check ${label}.`);
      } else if (param.type === "select" && !param.options?.some((one) => one.value === value)) {
        this.#errors.set(param.name, `Choose one of the options for ${label}.`);
      } else {
        remote.push(param);
      }
    }
    for (const { field } of this.addTimeSettings) {
      const value = this.#settings.get(field.name);
      const problem = value === undefined ? undefined : settingProblem(field, value);
      if (problem) this.#errors.set(field.name, problem);
    }
    await Promise.all(
      remote.map(async (param) => {
        const answer = await this.#library.api.json(
          "POST",
          "/admin/sources/validate-param",
          validated,
          {
            signal,
            body: {
              descriptorId: descriptor.id,
              deviceId: this.#deviceId,
              paramName: param.name,
              value: this.value(param.name).trim(),
            },
          },
        );
        if (!answer.valid) {
          this.#errors.set(param.name, answer.error ?? `Check ${fieldInSentence(param.label)}.`);
        }
      }),
    );
    return this.#errors.size === 0;
  }

  async #access(
    descriptor: SourceDescriptor,
    signal: AbortSignal,
    accountId: string | undefined,
    sourceId?: string,
  ): Promise<void> {
    if (!descriptor.permissionRequirements?.length) return;
    const target = {
      deviceId: this.#deviceId!,
      descriptorId: descriptor.id,
      accountId,
      sourceId,
      ...(sourceId === undefined ? { params: this.#params } : {}),
    };
    let allow = (): void => {};
    const allowed = new Promise<void>((resolve, reject) => {
      allow = resolve;
      signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
    });
    // A page left before anyone waits has nobody to tell.
    allowed.catch(() => {});
    const step = new AccessCheck(this.#app, target, () => allow());
    if (await step.start()) {
      step.dispose();
      return;
    }
    if (signal.aborted) step.dispose();
    signal.throwIfAborted();
    this.#show({ kind: "access", step });
    await allowed;
    this.#show({ kind: "working", label: "Connecting…" });
  }

  async #credentials(
    descriptor: SourceDescriptor,
    signal: AbortSignal,
    options: { another?: boolean; credentials?: boolean },
  ): Promise<void> {
    const spec = descriptor.credentials;
    if (!spec) return;
    if (options.credentials) return this.#askCredentials(descriptor, signal, true);
    if (options.another && spec.perAccount) this.#accountKey = undefined;
    // An account that is signed in again keeps its key unless the provider says it is missing.
    if (this.target?.purpose === "signIn" || (!spec.required && !spec.perAccount)) return;
    if (this.#accountKey) return;
    const { items } = await this.#library.api.json(
      "GET",
      `/admin/credentials${query({ deviceId: this.#deviceId })}`,
      credentialList,
      { signal },
    );
    const entry = items.find(({ fileKey }) => fileKey === spec.fileKey);
    if (!entry || (!spec.perAccount && entry.configured)) return;
    const unused = entry.brokeredAccounts?.some((account) => !this.#existing(account));
    if (unused && !options.another) return;
    await this.#askCredentials(descriptor, signal, false);
  }

  async #askCredentials(
    descriptor: SourceDescriptor,
    signal: AbortSignal,
    fieldsOnly: boolean,
  ): Promise<void> {
    const spec = descriptor.credentials!;
    const origin = await publicOrigin(this.#app, spec, signal);
    const fields = await new Promise<CredentialValues>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
      this.#show({
        kind: "credentials",
        step: new CredentialsStep(this.#app, {
          descriptor,
          spec,
          deviceId: this.#deviceId!,
          origin,
          fieldsOnly,
          onDone: resolve,
        }),
      });
    });
    if (spec.perAccount) {
      this.#accountKey = fields;
      return;
    }
    await this.#library.api.send("POST", `/admin/credentials/${pathPart(spec.fileKey)}`, {
      body: { deviceId: this.#deviceId, fields },
      signal,
    });
  }

  #existing(accountId: string): SourceRow | undefined {
    return this.#library.sources?.find(
      (row) => row.type === this.type && row.accountId === accountId,
    );
  }

  /** The accounts already on the chosen computer that the owner wants to connect. */
  async #knownAccounts(
    descriptor: SourceDescriptor,
    signal: AbortSignal,
    another: boolean,
  ): Promise<readonly string[]> {
    if (!descriptor.hasDiscover || another || this.target?.purpose === "signIn") return [];
    let found: readonly string[];
    try {
      const answer = await this.#library.api.json("POST", "/admin/sources/discover", discovered, {
        signal,
        body: { descriptorId: descriptor.id, deviceId: this.#deviceId },
      });
      found = answer.accounts;
    } catch (error) {
      if (isAbort(error) || !descriptor.hasAuthFlow) throw error;
      return [];
    }
    const proven = this.params.flatMap((param) =>
      this.value(param.name) && param.provesLocalAvailabilityForAccount
        ? [param.provesLocalAvailabilityForAccount]
        : [],
    );
    const accounts = [...new Set([...found, ...proven])].toSorted();
    const wanted = this.target?.source.accountId;
    if (wanted !== undefined) {
      if (accounts.includes(wanted)) return [wanted];
      if (descriptor.hasAuthFlow) return [];
      throw new OwnerError(
        `${deviceName(this.#app, this.#deviceId!)} doesn’t have the account this source collects.`,
      );
    }
    const offered = accounts.filter((account) => {
      const source = this.#existing(account);
      return !source || !source.enabled || !this.#collectsHere(source);
    });
    if (offered.length === 0) {
      if (descriptor.hasAuthFlow) return [];
      throw new OwnerError(
        accounts.length === 0
          ? "Omnesis found no account to connect on this computer."
          : "Every account on this computer is already connected.",
      );
    }
    if (offered.length === 1 && !descriptor.hasAuthFlow) return offered;
    const choice = await this.#ask<{ accounts: readonly string[] } | "another">(
      { kind: "accounts", accounts: offered },
      signal,
    );
    this.#show({ kind: "working", label: "Connecting…" });
    if (choice !== "another") return choice.accounts;
    if (descriptor.credentials?.perAccount) {
      await this.#askCredentials(descriptor, signal, false);
    }
    return [];
  }

  async #onlyAccount(descriptor: SourceDescriptor, signal: AbortSignal): Promise<string> {
    if (!descriptor.hasResolveAccountId) return "local";
    const { accountId } = await this.#library.api.json(
      "POST",
      "/admin/sources/resolve-account",
      z.object({ accountId: z.string() }),
      {
        signal,
        body: { descriptorId: descriptor.id, deviceId: this.#deviceId, params: this.#params },
      },
    );
    return accountId;
  }

  async #signIn(descriptor: SourceDescriptor, signal: AbortSignal): Promise<readonly string[]> {
    for (;;) {
      const step = new SignIn(this.#app, {
        descriptor,
        deviceId: this.#deviceId!,
        params: this.#params,
        credentials: this.#accountKey,
        accountId: this.target?.source.accountId,
        again: this.target?.purpose === "signIn",
      });
      this.#show({ kind: "signIn", step });
      try {
        const { accounts, notices } = await step.run();
        signal.throwIfAborted();
        this.#notices = notices;
        this.#show({ kind: "working", label: ADDING });
        if (accounts.length === 0) throw new OwnerError(FALLBACK);
        return accounts;
      } catch (error) {
        const missing = error instanceof SignInFailure && error.code === "missing-credentials";
        if (!missing || !descriptor.credentials) throw error;
        await this.#askCredentials(descriptor, signal, false);
      }
    }
  }

  #collectsHere(source: SourceRow): boolean {
    const { members } = sourcePolicy(source, this.#library.devices ?? []);
    return this.#deviceId !== undefined && members.includes(this.#deviceId);
  }

  /** Every source that uses the account starts again with the new sign-in. */
  async #loadSignIn(
    descriptor: SourceDescriptor,
    accountId: string,
    signal: AbortSignal,
  ): Promise<void> {
    await this.#library.api.send("POST", "/admin/sources/reauth-finalize", {
      signal,
      body: {
        deviceId: this.#deviceId,
        providerType: descriptor.provider?.id ?? descriptor.id,
        accountId,
        sourceType: descriptor.id,
      },
    });
  }

  async #finishRepair(
    descriptor: SourceDescriptor,
    accounts: readonly string[],
    signal: AbortSignal,
  ): Promise<Outcome> {
    const { source } = this.target!;
    if (!accounts.includes(source.accountId)) {
      throw new SignInAgain(OTHER_ACCOUNT);
    }
    await this.#loadSignIn(descriptor, source.accountId, signal);
    return { added: [], renewed: [source.accountId], paused: !source.enabled };
  }

  async #add(
    before: SourceDescriptor,
    accounts: readonly string[],
    signal: AbortSignal,
  ): Promise<Outcome> {
    if (this.#stage.kind !== "working") {
      this.#show({ kind: "working", label: ADDING });
    }
    const descriptor = await this.#bind(signal);
    if (!isDeepStrictEqual(before.params, descriptor.params)) {
      throw new SignInAgain(
        "This source’s settings changed on the chosen computer. Start again to review them.",
      );
    }
    const { target } = this;
    const added: string[] = [];
    const renewed: string[] = [];
    let paused = false;
    for (const account of accounts) {
      if (target && account !== target.source.accountId) {
        throw new SignInAgain(
          descriptor.hasAuthFlow
            ? OTHER_ACCOUNT
            : (descriptor.params ?? []).some(({ type }) => type === "path")
              ? OTHER_FOLDER
              : "That belongs to a different account than the one this source collects.",
        );
      }
      const source = this.#existing(account);
      // A computer that does not collect the source yet is checked for what was chosen on it here.
      const collected = source && this.#collectsHere(source) ? source.id : undefined;
      await this.#access(descriptor, signal, account, collected);
      if (source) {
        const now = await this.#reuse(descriptor, source, signal);
        if (now === "renewed") renewed.push(account);
        if (now === "paused") paused = true;
      } else if (target) {
        throw new OwnerError("This source was removed in the meantime. Add it again from Sources.");
      } else {
        await this.#create(descriptor, account, signal);
        added.push(account);
      }
    }
    return { added, renewed, paused };
  }

  async #create(descriptor: SourceDescriptor, account: string, signal: AbortSignal) {
    const params: Record<string, string> = { ...this.#params };
    const settings: Record<string, string | boolean> = {};
    for (const { field, omnesis } of this.addTimeSettings) {
      const value = this.#settings.get(field.name);
      if (value === undefined) continue;
      if (omnesis) settings[field.name] = value;
      else params[field.name] = String(value);
    }
    await this.#library.api.send("POST", "/admin/sources/add", {
      signal,
      body: {
        descriptorId: descriptor.id,
        deviceId: this.#deviceId,
        accountIds: [account],
        params,
        ...(Object.keys(settings).length > 0 ? { settings } : {}),
      },
    });
  }

  /**
   * The account is in the library already: resume it, collect it here too, or move it here. One that
   * no computer collects any more has nowhere to move from, so adding it here just continues it.
   */
  async #reuse(
    descriptor: SourceDescriptor,
    source: SourceRow,
    signal: AbortSignal,
  ): Promise<"collecting" | "renewed" | "paused"> {
    const { api } = this.#library;
    const path = `/admin/sources/${pathPart(source.id)}`;
    if (this.#collectsHere(source)) {
      if (!source.enabled) await api.send("PATCH", path, { signal, body: { enabled: true } });
      else if (this.#signedIn) {
        // The computer keeps collecting with the sign-in it had until it is told of the new one.
        await this.#loadSignIn(descriptor, source.accountId, signal);
        return "renewed";
      }
      return "collecting";
    }
    const { historical } = sourcePolicy(source, this.#library.devices ?? []);
    const names = memberParamNames(descriptor);
    const own = Object.entries(this.#params).filter(([name, value]) => names.has(name) && value);
    const memberConfig = own.length > 0 ? { params: Object.fromEntries(own) } : undefined;
    if (SHARED.includes(source.multiDeviceMode ?? "")) {
      await api.send("POST", `${path}/members`, {
        signal,
        body: { deviceId: this.#deviceId, ...(memberConfig ? { memberConfig } : {}) },
      });
      if (!historical) return source.enabled ? "collecting" : "paused";
      if (!source.enabled) await api.send("PATCH", path, { signal, body: { enabled: true } });
      return "collecting";
    }
    if (!historical) {
      if (this.target?.purpose !== "move") {
        await this.#ask<"move">({ kind: "move", source }, signal);
      }
      this.#show({ kind: "working", label: "Moving it…" });
    }
    const current = await api.json("GET", path, held, { signal });
    await api.send("PATCH", path, {
      signal,
      body: {
        deviceId: this.#deviceId,
        expectedRevision: current.revision,
        ...(historical ? { enabled: true } : {}),
        ...(memberConfig ? { memberConfig } : {}),
      },
    });
    return historical || current.source.enabled ? "collecting" : "paused";
  }
}
