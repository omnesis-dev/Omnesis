// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setTimeout as delay } from "node:timers/promises";
import { catchSignIn, type SignInCatcher } from "@omnesis/core/sign-in-catcher";
import {
  catchPlan,
  DEFAULT_SIGN_IN_PAGE,
  readReturnAddress,
  signInPageStart,
  type SignInReturn,
} from "@omnesis/core/sign-in-return";
import { z } from "zod";
import { isLoopback } from "../../app/lifecycle.js";
import { isBrowsable } from "../../app/session.js";
import { isAbort, LibraryRefusal, pathPart } from "../../library/api.js";
import { settingField, sourceParam, type SourceDescriptor } from "../../library/descriptors.js";
import { isRefusal, isTransient, OwnerError, plainFailure } from "../../app/plain-failure.js";
import { qrModules } from "../../library/qr.js";
import { Model } from "../../runtime/model.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { paramShape, settingShape, sourceField, type FieldShape } from "./fields.js";
import { spokenError } from "./health.js";
import { collectorInSentence, deviceName, thisCollector } from "./identity.js";
import { prose } from "./prose.js";
import { fieldInSentence, matches } from "./settings-editing.js";
import type { ReturnWay } from "@omnesis/core";
import type { App } from "../../app/app.js";
import type { Library } from "../../library/library.js";

const POLL_MS = 1_000;
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 10_000];
/** A sign-in that is still open after this long may have ended on a page that did not load. */
const STUCK_MS = 60_000;

const CHOOSE_A_WAY = "Choose another way for the sign-in to come back.";

/** What the browser shows once it is back on this computer. */
const PAGES = {
  done: {
    title: "Go back to Omnesis",
    text: "Omnesis is finishing the sign-in. You can close this page.",
  },
  refused: {
    title: "You didn’t sign in",
    text: "Nothing was connected. You can close this page and go back to Omnesis.",
  },
};

/**
 * What this computer does about a sign-in that ends on `localhost` while another one collects:
 *
 *  - `starting`: it is about to listen there, and the browser opens after that;
 *  - `listening`: the browser comes back here, and this step goes on by itself;
 *  - `caught`: it came back, and the code is on its way to the library;
 *  - `open`: nobody listens for this step. The program that holds the address may still be the one
 *    that collects, so the browser opens all the same.
 */
type Return = "starting" | "listening" | "caught" | "open";

const returnWay: z.ZodType<ReturnWay> = z.object({
  via: z.enum(["loopback", "gateway", "page"]),
  address: z.string(),
  skip: z.array(z.string()),
  current: z.boolean().optional().catch(undefined),
  passedOver: z.boolean().optional().catch(undefined),
});

/** The ways this version can offer. One it cannot read is left out. */
const returnWays = z
  .array(z.unknown())
  .catch([])
  .transform((ways) =>
    ways.flatMap((way) => {
      const read = returnWay.safeParse(way);
      return read.success ? [read.data] : [];
    }),
  );

const challenge = z.looseObject({
  kind: z.string(),
  title: z.string().transform(spokenError),
  instructions: z.string().transform(spokenError).nullish(),
  url: z.string().nullish(),
  data: z.string().nullish(),
  fields: z.array(sourceParam).nullish(),
  schema: z.record(z.string(), settingField.omit({ name: true })).nullish(),
  prefill: z.record(z.string(), z.string()).nullish(),
  pattern: z.string().nullish(),
  patternHint: z.string().nullish(),
  /** How the provider hands the sign-in back, such as to a page on the collecting computer. */
  via: z.string().nullish(),
  /** The page a sign-in goes through when `via` is `page`. */
  page: z.string().nullish(),
  /** What `returns.skip` takes to start over on the next way, when there is one. */
  otherWay: z.array(z.string()).nullish(),
  /** Every way the sign-in can come back, in the order they are tried. */
  ways: returnWays,
  /** This computer may take a sign-in that ends on `localhost` itself. */
  catchable: z.boolean().nullish(),
  expiresAt: z.string().nullish(),
});
type Challenge = z.infer<typeof challenge>;

const flow = z.looseObject({
  state: z.string(),
  message: z.string().nullish(),
  authUrl: z.string().nullish(),
  qrData: z.string().nullish(),
  widget: z.unknown().optional(),
  pendingChallenge: z
    .looseObject({ id: z.string(), expectsAnswer: z.boolean(), challenge })
    .nullish(),
  errorMessage: z.string().nullish(),
  errorDetail: z
    .looseObject({
      code: z.string().nullish(),
      remedy: z.string().nullish(),
      retryAfterMs: z.number().nullish(),
    })
    .nullish(),
  resolvedAccountId: z.string().nullish(),
  resolvedAccountIds: z.array(z.string()).nullish(),
  resolvedNotices: z
    .array(z.looseObject({ title: z.string(), detail: z.string().nullish() }))
    .nullish(),
});
type Flow = z.infer<typeof flow>;

/** Why a sign-in ended without an account. */
export class SignInFailure extends OwnerError {
  constructor(
    message: string,
    readonly code?: string,
    readonly retryAt?: number,
  ) {
    super(message);
  }

  /** The owner turned the request down at the provider. */
  get cancelled(): boolean {
    return this.code === "denied";
  }

  /** The provider does not know the access key the owner entered. */
  get keyRefused(): boolean {
    return this.code === "credential-rejected";
  }

  /** The sign-in worked, for another account than the one it was for. */
  get otherAccount(): boolean {
    return this.code === "identity-mismatch";
  }

  /** Asking the provider again in the same way would end the same way. */
  get final(): boolean {
    return ["unsupported", "insecure-connection", "duplicate"].some((code) => code === this.code);
  }
}

export interface SignInResult {
  readonly accounts: readonly string[];
  readonly notices: readonly { title: string; detail?: string | null | undefined }[];
}

const sentence = (text: string): string => (/[.!?…]$/.test(text) ? text : `${text}.`);

export const NOTHING_CONNECTED = "Nothing was connected.";

/** What the owner reads about a sign-in that ended with an error. */
function endedWith({ errorMessage, errorDetail }: Flow): string {
  const said = errorMessage?.trim();
  const remedy = errorDetail?.remedy?.trim();
  if (errorDetail?.code === "denied" && !said && !remedy) return NOTHING_CONNECTED;
  if (errorDetail?.code === "credential-rejected" || errorDetail?.code === "denied") {
    // The source names what was refused, which its remedy may leave out. It
    // also says "denied" when a platform turns the account down.
    const parts = [said, said?.includes(remedy ?? "") ? undefined : remedy].filter(Boolean);
    return (
      parts.map((part) => sentence(part!)).join(" ") ||
      "The provider didn’t accept the details you entered."
    );
  }
  return remedy || "The sign-in didn’t finish. Try again.";
}

/** The owner took another way for the sign-in to come back than the ones in `skip`. */
interface OtherWay {
  readonly skip: readonly string[];
}

export interface SignInRequest {
  readonly descriptor: SourceDescriptor;
  readonly deviceId: string;
  readonly params: Readonly<Record<string, string>>;
  readonly credentials?: Readonly<Record<string, string>> | undefined;
  readonly accountId?: string | undefined;
  /** The account is in the library already, and its sign-in ran out. */
  readonly again: boolean;
}

interface Question {
  readonly name: string;
  readonly shape: FieldShape;
  readonly pattern?: string | null | undefined;
  readonly patternHint?: string | null | undefined;
}

/** One sign-in with a provider: follows it and asks the owner whatever it needs. */
export class SignIn extends Model {
  readonly #app: App;
  /** The library this began in, which it also ends in. */
  readonly #library: Library;
  readonly #request: SignInRequest;
  readonly #stop = new AbortController();
  #flowId: string | undefined;
  #flow: Flow | undefined;
  #answers = new Map<string, string>();
  /** The sign-in address this step is for. */
  #page: string | undefined;
  #openedAt = 0;
  /** Absent when this computer has no part in how the sign-in ends. */
  #return: Return | undefined;
  #catcher: SignInCatcher | undefined;
  #switch: (other: OtherWay) => void = () => {};
  readonly #refused = Promise.withResolvers<never>();
  /** Until the owner says otherwise, help shows once nothing here waits for the browser. */
  #helping: boolean | undefined;
  /** The owner chose to paste the address of the last page. */
  #pasting = false;
  #sending = false;
  #answered: string | undefined;
  #failure: string | undefined;
  /** What is wrong with an answer, by the name of its question. */
  readonly #wrong = new Map<string, string>();
  #reconnecting = false;

  constructor(app: App, request: SignInRequest) {
    super();
    this.#app = app;
    this.#library = app.library;
    this.#request = request;
    this.own(() => {
      this.#stop.abort();
      this.#stopListening();
      this.#cancel();
    });
  }

  /** Resolves with the accounts the owner signed in to. */
  async run(): Promise<SignInResult> {
    for (let skip: readonly string[] = []; ;) {
      const ended = await this.#attempt(skip);
      if ("accounts" in ended) return ended;
      ({ skip } = ended);
    }
  }

  /** One sign-in, to its end or to the ways to skip when the owner takes another. */
  async #attempt(skip: readonly string[]): Promise<SignInResult | OtherWay> {
    const { descriptor, deviceId, params, credentials, accountId } = this.#request;
    const started = await this.#library.api.json(
      "POST",
      "/admin/auth-flows",
      z.object({ flowId: z.string() }),
      {
        body: {
          sourceType: descriptor.id,
          deviceId,
          params,
          renders: ["redirect", "code", "qr", "fields", "wait"],
          returns: {
            localhost: "caught",
            page: this.#throughPage(DEFAULT_SIGN_IN_PAGE, "https://provider.example/") !== null,
            ...(skip.length ? { skip } : {}),
          },
          ...(credentials ? { credentials } : {}),
          ...(accountId === undefined ? {} : { accountId }),
        },
      },
    );
    this.#flowId = started.flowId;
    if (this.disposed) {
      this.#cancel();
      throw new DOMException("The sign-in was left.", "AbortError");
    }
    const elsewhere = Promise.withResolvers<OtherWay>();
    this.#switch = elsewhere.resolve;
    const left = new AbortController();
    const signal = AbortSignal.any([this.#stop.signal, left.signal]);
    const followed = this.#follow(signal);
    // Its end is nobody's concern once another way was taken.
    followed.catch(() => {});
    try {
      return await Promise.race([followed, this.#refused.promise, elsewhere.promise]);
    } finally {
      left.abort();
    }
  }

  async #follow(signal: AbortSignal): Promise<SignInResult> {
    for (let failures = 0; ;) {
      let next: Flow;
      try {
        next = await this.#library.api.json("GET", this.#path(), flow, { signal });
        failures = 0;
      } catch (error) {
        if (isAbort(error) || !isTransient(error)) throw error;
        this.#reconnecting = true;
        this.changed();
        await delay(BACKOFF_MS[Math.min(failures++, BACKOFF_MS.length - 1)], undefined, { signal });
        continue;
      }
      signal.throwIfAborted();
      this.#receive(next);
      if (next.state === "completed") {
        this.#flowId = undefined;
        const accounts = next.resolvedAccountIds?.length
          ? next.resolvedAccountIds
          : next.resolvedAccountId
            ? [next.resolvedAccountId]
            : [];
        return { accounts, notices: next.resolvedNotices ?? [] };
      }
      if (next.state === "error") {
        this.#flowId = undefined;
        const { code, retryAfterMs } = next.errorDetail ?? {};
        throw new SignInFailure(
          endedWith(next),
          code ?? undefined,
          retryAfterMs ? Date.now() + retryAfterMs : undefined,
        );
      }
      await delay(POLL_MS, undefined, { signal });
    }
  }

  #receive(next: Flow): void {
    const previous = this.#flow?.pendingChallenge?.id;
    const pending = next.pendingChallenge;
    this.#flow = next;
    this.#reconnecting = false;
    if (pending?.id !== previous) {
      this.#answers = new Map(Object.entries(pending?.challenge.prefill ?? {}));
      for (const [name, field] of Object.entries(pending?.challenge.schema ?? {})) {
        if (field.default != null && !this.#answers.has(name)) {
          this.#answers.set(name, String(field.default as string));
        }
      }
      this.#failure = undefined;
      this.#wrong.clear();
      // The browser hands over to a question here, or the other way round.
      if (
        previous !== undefined &&
        pending?.expectsAnswer &&
        pending.challenge.kind !== "redirect"
      ) {
        this.#app.run(this.#app.call("presentWindow", {}));
      }
    }
    const url = this.#url;
    if (url === undefined) this.#stopListening();
    else if (url !== this.#page) this.#app.run(this.#begin(url));
    this.changed();
  }

  get #url(): string | undefined {
    const url =
      this.#flow?.pendingChallenge?.challenge.kind === "redirect"
        ? this.#flow.pendingChallenge.challenge.url
        : this.#flow?.pendingChallenge
          ? undefined
          : this.#flow?.authUrl;
    return url && isBrowsable(url) ? url : undefined;
  }

  /** The provider returns to an address that exists only on the computer that collects. */
  #endsElsewhere(url: string): boolean {
    return (
      (this.#flow?.pendingChallenge?.challenge.via === "loopback" || returnsToLoopback(url)) &&
      this.#request.deviceId !== thisCollector(this.#app)
    );
  }

  /** Opens the sign-in, once this computer listens for its end where that is up to it. */
  async #begin(url: string): Promise<void> {
    this.#stopListening();
    this.#page = url;
    this.#return = undefined;
    if (!this.#endsElsewhere(url)) {
      this.#open(url);
      return;
    }
    const pending = this.#flow?.pendingChallenge;
    const plan = pending?.challenge.catchable && pending.expectsAnswer ? catchPlan(url) : null;
    if (!plan) return;
    this.#return = "starting";
    const catcher = await catchSignIn(plan, PAGES);
    if (this.disposed || this.#page !== url) {
      catcher?.close();
      return;
    }
    // Another program holds the address, so this sign-in could not come back to it.
    if (!catcher && this.#otherWay) {
      this.#startOver(this.#otherWay);
      return;
    }
    this.#catcher = catcher ?? undefined;
    this.#return = catcher ? "listening" : "open";
    this.#open(url);
    this.changed();
    if (catcher) await this.#bringBack(catcher);
  }

  async #bringBack(catcher: SignInCatcher): Promise<void> {
    const back = await catcher.result;
    // Another step took over, or this one was left.
    if (this.#catcher !== catcher) return;
    this.#stopListening();
    if (back === null) {
      this.changed();
      return;
    }
    this.#app.run(this.#app.call("presentWindow", {}));
    if (back.kind === "code") {
      await this.#deliver({ code: back.code, ...(back.scope ? { scope: back.scope } : {}) });
      return;
    }
    this.#refuse(back.denied);
  }

  /** The provider sent the browser back without an account. */
  #refuse(denied: boolean): void {
    this.#cancel({ reason: denied ? "denied" : "failed" });
    this.#refused.reject(
      new SignInFailure(
        denied ? NOTHING_CONNECTED : "The provider ended the sign-in. Try again.",
        denied ? "denied" : undefined,
      ),
    );
  }

  /** The provider gives a code once, so it is kept until the library has it. */
  async #deliver(body: { code: string; scope?: string }): Promise<void> {
    const { signal } = this.#stop;
    this.#return = "caught";
    this.changed();
    for (let failures = 0; ;) {
      try {
        await this.#library.api.send("POST", `${this.#path()}/code`, { body, signal });
        return;
      } catch (error) {
        // The library has it already, or the sign-in ended: the next report says which.
        if (this.disposed || this.#flowId === undefined || isRefusal(error, 409)) return;
        if (!isTransient(error)) {
          this.#return = "open";
          this.#failure = plainFailure(error, "Omnesis couldn’t finish this sign-in. Try again.");
          this.changed();
          return;
        }
        this.#reconnecting = true;
        this.changed();
      }
      try {
        await delay(BACKOFF_MS[Math.min(failures++, BACKOFF_MS.length - 1)], undefined, { signal });
      } catch {
        return;
      }
    }
  }

  /** The next way for this sign-in to come back, when the library knows one. */
  get #otherWay(): string[] | undefined {
    const otherWay = this.#flow?.pendingChallenge?.challenge.otherWay;
    return otherWay?.length ? otherWay : undefined;
  }

  get #ways(): readonly ReturnWay[] {
    return this.#flow?.pendingChallenge?.challenge.ways ?? [];
  }

  /** Leaves this attempt and starts over on the way that is left without those in `skip`. */
  #startOver(skip: string[]): void {
    this.#stopListening();
    this.#cancel();
    this.#flow = undefined;
    this.#page = undefined;
    this.#return = undefined;
    this.#helping = undefined;
    this.#pasting = false;
    this.#failure = undefined;
    this.changed();
    this.#switch({ skip });
  }

  /** The address that opens `url` through a sign-in page which returns to this library. */
  #throughPage(page: string, url: string): string | null {
    return signInPageStart(page, url, new URL(this.#library.api.webPage("/")).origin);
  }

  #stopListening(): void {
    const catcher = this.#catcher;
    this.#catcher = undefined;
    if (this.#return === "listening") this.#return = "open";
    catcher?.close();
  }

  #open(url: string): void {
    this.#openedAt = Date.now();
    const { via, page } = this.#flow?.pendingChallenge?.challenge ?? {};
    const start = via === "page" && page ? this.#throughPage(page, url) : null;
    this.#app.run(this.#app.call("openUrl", { url: start ?? url }));
  }

  render(): Children {
    const pending = this.#flow?.pendingChallenge;
    return [
      this.#reconnecting &&
        ui.statusCard({
          name: "source-auth-reconnecting",
          kind: "info",
          title: "Omnesis can’t check on the sign-in right now. It keeps trying.",
        }),
      this.#failure !== undefined &&
        ui.statusCard({
          name: "source-auth-refused",
          kind: "failed",
          title: this.#failure,
        }),
      pending ? this.#challenge(pending.challenge, pending.expectsAnswer) : this.#plain(),
    ];
  }

  /** A provider that reports only an address or a code, without a question around it. */
  #plain(): Children {
    if (this.#flow?.widget != null) return this.#elsewhere();
    if (this.#flow?.qrData) return this.#qr(this.#flow.qrData, undefined);
    if (this.#url !== undefined) return this.#redirect(undefined, undefined);
    return this.#waiting(spokenError(this.#flow?.message ?? "Getting the sign-in ready…"));
  }

  #challenge(asked: Challenge, expectsAnswer: boolean): Children {
    const left = asked.expiresAt ? Date.parse(asked.expiresAt) - Date.now() : undefined;
    if (left !== undefined && left < 0 && expectsAnswer) {
      return ui.statusCard({
        name: "source-auth-expired",
        kind: "attention",
        title: "This step expired",
        message: "Start again to get a new one.",
        actions: ui.button({
          name: "source-auth-start-again",
          title: "Start Again",
          style: "suggested",
          onActivate: () => this.#startOver([]),
        }),
      });
    }
    switch (asked.kind) {
      case "redirect":
        return this.#redirect(asked.title, asked.instructions);
      case "qr":
        return this.#qr(asked.data ?? "", asked);
      case "wait":
        return this.#notice(asked);
      case "code":
      case "fields":
        return expectsAnswer ? this.#questions(asked) : this.#notice(asked);
      case "widget":
        return this.#elsewhere();
      default:
        return ui.statusCard({
          name: "source-auth-unsupported",
          kind: "attention",
          title: "Update Omnesis to finish this sign-in",
        });
    }
  }

  #waiting(label: string): UiNode {
    return ui.progress({ name: "source-auth-waiting", label });
  }

  /** A step that goes on by itself once the owner did what it says, somewhere else. */
  #notice(asked: Challenge): Children {
    return ui.card(
      { key: "waiting", padded: true },
      asked.instructions && prose(this.#app, asked.instructions),
      this.#waiting(asked.title),
      this.#browserButton(asked, "suggested"),
    );
  }

  /** The page a step refers to. Unlike a redirect, it opens only when the owner asks. */
  #browserButton({ url }: Challenge, style: "suggested" | "normal"): UiNode | false {
    return (
      url != null &&
      isBrowsable(url) &&
      ui.button({
        name: "source-auth-browse",
        title: "Open in Browser",
        symbol: "external",
        style,
        onActivate: () => this.#app.run(this.#app.call("openUrl", { url })),
      })
    );
  }

  /** The provider's own sign-in window only works inside a web page. */
  #elsewhere(): UiNode {
    const { again, descriptor } = this.#request;
    return ui.statusCard({
      name: "source-auth-browser",
      kind: "off",
      title: "Finish this sign-in in your browser",
      message: again
        ? "This provider signs you in with a window of its own. Sign in again on your library’s page, and collection resumes by itself."
        : "This provider signs you in with a window of its own. Add the source on your library’s page, and it appears here.",
      actions: ui.button({
        name: "source-auth-portal",
        title: "Open Your Library’s Page",
        symbol: "external",
        style: "suggested",
        onActivate: () => {
          // The list of sources there asks for the sign-ins that ran out.
          const page = again ? "/portal/sources" : `/portal/sources/add/${pathPart(descriptor.id)}`;
          const url = this.#library.api.webPage(page);
          this.#app.run(this.#app.call("openUrl", { url }));
        },
      }),
    });
  }

  /** The browser ends on the library's own address, and nothing has to listen here. */
  get #comesBackAlone(): boolean {
    const pending = this.#flow?.pendingChallenge;
    if (!pending?.expectsAnswer || !pending.challenge.catchable) return false;
    return pending.challenge.via === "gateway" || pending.challenge.via === "page";
  }

  #redirect(title: string | undefined, instructions: string | null | undefined): Children {
    const url = this.#url;
    if (url === undefined) {
      return ui.statusCard({
        name: "source-auth-invalid",
        kind: "failed",
        title: "Omnesis received a sign-in address it can’t open",
        message: "Go back and start again.",
      });
    }
    const accepts =
      this.#flow?.pendingChallenge?.expectsAnswer === true ||
      this.#request.descriptor.acceptsAuthCode === true;
    if (this.#return === "starting") return this.#waiting("Getting the sign-in ready…");
    if (this.#return === "caught") return this.#waiting("Finishing the sign-in…");
    if (this.#return === undefined && this.#endsElsewhere(url)) {
      return this.#handOver(url, instructions, accepts);
    }
    const helps =
      this.#return === "listening" ||
      this.#comesBackAlone ||
      !!this.#otherWay ||
      this.#ways.length > 0;
    const helping = helps && (this.#helping ?? this.#return === "open");
    return [
      ui.card(
        { key: "waiting", padded: true },
        ui.text({
          name: "source-auth-title",
          style: "heading",
          text: title ?? `Allow Omnesis to read ${this.#request.descriptor.name}`,
        }),
        ui.text({ text: instructions ?? "Sign in and approve the access Omnesis asks for." }),
        this.#waiting("Waiting for your browser. Omnesis goes on by itself…"),
        !(helping && this.#pasting) &&
          ui.button({
            name: "source-auth-reopen",
            title: "Open the Sign-In Page Again",
            style: "link",
            onActivate: () => this.#open(url),
          }),
      ),
      helps && this.#help(url, helping, accepts),
      accepts &&
        !helps &&
        (this.#return === "open" ||
          (this.#return === undefined && Date.now() - this.#openedAt > STUCK_MS)) &&
        ui.card(
          { key: "address", padded: true },
          ui.text({ style: "heading", text: "Did your browser show an error page?" }),
          ui.text({
            tone: "secondary",
            text: "If the page after you approved doesn’t load, copy the whole address from your browser’s address bar and paste it here.",
          }),
          this.#addressRow(),
          this.#sendAddress(),
        ),
    ];
  }

  /** For a browser that did not reach this computer, such as one on another computer. */
  #help(url: string, helping: boolean, accepts: boolean): UiNode {
    const { words } = this.#app;
    const caught = this.#flow?.pendingChallenge?.challenge.catchable === true;
    const here = caught ? words.ThisComputer : deviceName(this.#app, this.#request.deviceId);
    return ui.group(
      { key: "help" },
      ui.expander(
        {
          name: "source-auth-help",
          title: "It did not come back?",
          expanded: helping,
          onToggle: (open) => {
            this.#helping = open;
            this.changed();
          },
        },
        helping && [
          ui.text({ text: CHOOSE_A_WAY, tone: "secondary" }),
          this.#choices(url, here, accepts),
        ],
      ),
    );
  }

  /** The ways for the sign-in to come back, one a row. `localhost` names the computer that is. */
  #choices(url: string, localhost: string, accepts: boolean): Children {
    const names = {
      gateway: "Your gateway",
      page: "Omnesis sign-in page",
      loopback: localhost,
    };
    const ways = this.#ways;
    const next = ways.length === 0 ? this.#otherWay : undefined;
    return [
      ways.map(({ via, address, skip, current, passedOver }, index) =>
        ui.row({
          name: `source-auth-way-${index + 1}`,
          title: names[via],
          subtitle: address,
          value: current
            ? this.#pasting
              ? undefined
              : "Using this one"
            : passedOver
              ? "Skipped last time"
              : undefined,
          onActivate: current ? undefined : () => this.#startOver(skip),
        }),
      ),
      next &&
        ui.row({
          name: "source-auth-other-way",
          title: "Try another way",
          onActivate: () => this.#startOver(next),
        }),
      accepts && [
        ui.row({
          name: "source-auth-paste",
          title: "Paste it yourself",
          subtitle: "Finish in any browser, then paste the last page’s address.",
          expanded: this.#pasting,
          onActivate: () => {
            this.#pasting = !this.#pasting;
            this.changed();
          },
        }),
        this.#pasting && [
          ui.button({
            name: "source-auth-open",
            title: "Open the Sign-In Page",
            symbol: "external",
            onActivate: () => this.#open(url),
          }),
          this.#addressRow(),
          this.#sendAddress(),
        ],
      ],
    ];
  }

  /**
   * A sign-in whose last page only loads on the computer that collects: the link goes there, and this
   * step moves on by itself once it is done. The owner can also carry the address of that last page
   * over, or choose another way back.
   */
  #handOver(url: string, instructions: string | null | undefined, accepts: boolean): Children {
    const app = this.#app;
    const computer = collectorInSentence(app, this.#request.deviceId);
    const choices = accepts || this.#ways.length > 0 || !!this.#otherWay;
    return [
      ui.statusCard({
        name: "source-auth-elsewhere",
        kind: "attention",
        title: `Sign in on ${computer}`,
        message: `The last page of this sign-in only loads on ${computer}. Open this link in any browser there.`,
        actions: ui.button({
          name: "source-auth-copy-link",
          title: "Copy Link",
          symbol: "copy",
          style: "suggested",
          onActivate: () =>
            app.run(
              app.call("copyText", { text: url }).then(() => app.call("toast", { text: "Copied" })),
            ),
        }),
      }),
      instructions && prose(app, instructions),
      this.#waiting(`Waiting for the sign-in to finish on ${computer}…`),
      choices &&
        ui.group({ key: "ways", title: CHOOSE_A_WAY }, this.#choices(url, computer, accepts)),
    ];
  }

  #addressRow(): UiNode {
    return ui.textRow({
      name: "source-auth-answer",
      label: "Address of the last page",
      value: this.#answers.get("url") ?? "",
      input: "url",
      disabled: this.#sending,
      onChange: (value) => this.#answer("url", value),
      onSubmit: () => void this.#send(),
    });
  }

  #sendAddress(): UiNode {
    return this.#sendButton(!this.#answers.get("url")?.trim());
  }

  #qr(data: string, asked: Challenge | undefined): Children {
    if (!data) return this.#waiting("Getting a code…");
    return [
      ui.text({
        text: asked?.title ?? "Scan this code with the app on your phone",
        style: "heading",
      }),
      asked?.instructions && prose(this.#app, asked.instructions),
      asked && this.#browserButton(asked, "normal"),
      ui.qr({
        name: "source-auth-qr",
        modules: qrModules(data),
        description: `Code that signs in to ${this.#request.descriptor.name}`,
      }),
      this.#waiting("Waiting for your phone…"),
    ];
  }

  #questions(asked: Challenge): Children {
    const questions = this.#asked(asked);
    const blank = questions.some(
      ({ name, shape }) => shape.required !== false && !this.#answers.get(name)?.trim(),
    );
    return [
      ui.card(
        { key: "questions", padded: true },
        ui.text({ style: "heading", text: asked.title }),
        asked.instructions && prose(this.#app, asked.instructions, "secondary"),
        questions.map(({ name, shape }) =>
          sourceField(this.#app, {
            name: name === "code" ? "source-auth-answer" : `source-auth-answer-${name}`,
            field: shape,
            value: this.#answers.get(name) ?? "",
            error: this.#wrong.get(name),
            disabled: this.#sending,
            local: this.#request.deviceId === thisCollector(this.#app),
            onChange: (value) => this.#answer(name, String(value)),
            onSubmit: () => void this.#send(),
          }),
        ),
        this.#browserButton(asked, "normal"),
        this.#sendButton(blank),
      ),
    ];
  }

  #asked(asked: Challenge): Question[] {
    if (asked.kind === "code") {
      return [
        {
          name: "code",
          shape: { kind: "string", label: "Code" },
          pattern: asked.pattern,
          patternHint: asked.patternHint,
        },
      ];
    }
    if (asked.fields?.length) {
      return asked.fields.map((param) => ({
        name: param.name,
        shape: { ...paramShape(param), required: param.required === true },
        pattern: param.pattern,
        patternHint: param.patternHint,
      }));
    }
    return Object.entries(asked.schema ?? {}).map(([name, field]) => ({
      name,
      shape: { ...settingShape({ ...field, name }), required: field.required === true },
      pattern: field.pattern,
      patternHint: field.patternHint,
    }));
  }

  #sendButton(disabled: boolean): UiNode {
    // Once sent, the provider checks the answer; the next report replaces this page.
    const checking = this.#sending || this.#answered === this.#flow?.pendingChallenge?.id;
    return ui.stack(
      { direction: "horizontal", justify: "end" },
      ui.button({
        name: "source-auth-submit",
        title: "Continue",
        style: "suggested",
        busy: checking && this.#answered !== undefined,
        disabled: disabled || (checking && this.#answered !== undefined),
        isDefault: true,
        onActivate: () => void this.#send(),
      }),
    );
  }

  #answer(name: string, value: string): void {
    this.#answers.set(name, value);
    this.#wrong.delete(name);
    this.#failure = undefined;
    this.changed();
  }

  /** Whether every answer looks as its question asks. One that doesn't is marked in its field. */
  #fits(asked: Challenge): boolean {
    this.#wrong.clear();
    if (asked.kind === "redirect") return true;
    for (const { name, shape, pattern, patternHint } of this.#asked(asked)) {
      const value = (this.#answers.get(name) ?? "").trim();
      if (value !== "" && !matches(pattern, value)) {
        this.#wrong.set(name, patternHint ?? `Check ${fieldInSentence(shape.label)}.`);
      }
    }
    this.changed();
    return this.#wrong.size === 0;
  }

  async #send(): Promise<void> {
    const pending = this.#flow?.pendingChallenge;
    if (this.#sending || (pending && !this.#fits(pending.challenge))) return;
    this.#sending = true;
    this.#failure = undefined;
    this.#answered = pending?.id ?? "";
    this.changed();
    try {
      const { api } = this.#library;
      if (!pending || pending.challenge.kind === "redirect") {
        const back = pasted(this.#page, this.#answers.get("url")!.trim());
        if (back.kind === "refused") {
          this.#refuse(back.denied);
          return;
        }
        const { code, scope } = back;
        await api.send("POST", `${this.#path()}/code`, {
          body: { code, ...(scope ? { scope } : {}) },
        });
      } else {
        const answer: Record<string, string | number | boolean> = {};
        for (const { name, shape } of this.#asked(pending.challenge)) {
          const value = (this.#answers.get(name) ?? "").trim();
          if (value !== "" || shape.required) answer[name] = typed(shape.kind, value);
        }
        await api.send("POST", `${this.#path()}/answer`, {
          body: { challengeId: pending.id, answer },
        });
      }
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#answered = undefined;
      // Another question already replaced this one; the next report shows it.
      if (!(error instanceof LibraryRefusal && error.status === 409)) {
        this.#failure = plainFailure(error, "Omnesis couldn’t send that. Try again.");
      }
    } finally {
      this.#sending = false;
      if (!this.disposed) this.changed();
    }
  }

  #path(): string {
    return `/admin/auth-flows/${pathPart(this.#flowId!)}`;
  }

  #cancel(body?: { reason: "denied" | "failed" }): void {
    if (this.#flowId === undefined) return;
    const path = `${this.#path()}/cancel`;
    this.#flowId = undefined;
    this.#library.api.send("POST", path, body && { body }).catch(() => {
      // An abandoned sign-in also ends on its own.
    });
  }
}

/** An answer as the kind of value the question declares. */
function typed(kind: string, value: string): string | number | boolean {
  if (kind === "boolean") return value === "true";
  return kind === "number" && value !== "" ? Number(value) : value;
}

/** What the owner pasted: the address of the last page of the sign-in at `page`, or its code. */
function pasted(
  page: string | undefined,
  text: string,
): Exclude<SignInReturn, { kind: "ignored" }> {
  const address = URL.parse(text);
  if (!address?.protocol.startsWith("http")) return { kind: "code", code: text };
  const plan = page === undefined ? null : catchPlan(page);
  if (plan) {
    const back = readReturnAddress(plan, text);
    if (back.kind !== "ignored") return back;
  } else {
    const code = address.searchParams.get("code");
    if (code) return { kind: "code", code };
  }
  throw new OwnerError(
    "That isn’t the address this sign-in ended on. Copy it from the last page and paste it again.",
  );
}

/** Whether a provider sends the browser back to the computer it runs on. */
export function returnsToLoopback(authorize: string): boolean {
  const target = URL.parse(authorize)?.searchParams.get("redirect_uri");
  const host = target ? URL.parse(target)?.hostname : undefined;
  return host !== undefined && isLoopback(host);
}
