// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { isLoopback } from "../../app/lifecycle.js";
import { isBrowsable } from "../../app/session.js";
import { isAbort, LibraryRefusal, pathPart } from "../../library/api.js";
import { settingField, sourceParam, type SourceDescriptor } from "../../library/descriptors.js";
import { isTransient, OwnerError, plainFailure } from "../../app/plain-failure.js";
import { qrModules } from "../../library/qr.js";
import { Model } from "../../runtime/model.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { paramShape, settingShape, sourceField, type FieldShape } from "./fields.js";
import { deviceName, thisCollector } from "./identity.js";
import { prose } from "./prose.js";
import { matches } from "./settings-editing.js";
import type { App } from "../../app/app.js";
import type { Library } from "../../library/library.js";

const POLL_MS = 1_000;
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 10_000];
/** A sign-in that is still open after this long may have ended on a page that did not load. */
const STUCK_MS = 60_000;

const challenge = z.looseObject({
  kind: z.string(),
  title: z.string(),
  instructions: z.string().nullish(),
  url: z.string().nullish(),
  data: z.string().nullish(),
  fields: z.array(sourceParam).nullish(),
  schema: z.record(z.string(), settingField.omit({ name: true })).nullish(),
  prefill: z.record(z.string(), z.string()).nullish(),
  pattern: z.string().nullish(),
  patternHint: z.string().nullish(),
  /** How the provider hands the sign-in back, such as to a page on the collecting computer. */
  via: z.string().nullish(),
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
    readonly code: string | undefined,
    readonly retryAt: number | undefined,
  ) {
    super(message);
  }

  /** Asking the provider again in the same way would end the same way. */
  get final(): boolean {
    return ["denied", "unsupported", "insecure-connection", "identity-mismatch", "duplicate"].some(
      (code) => code === this.code,
    );
  }
}

export interface SignInResult {
  readonly accounts: readonly string[];
  readonly notices: readonly { title: string; detail?: string | null | undefined }[];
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
  #opened: string | undefined;
  #openedAt = 0;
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
      this.#cancel();
    });
  }

  /** Resolves with the accounts the owner signed in to. */
  async run(): Promise<SignInResult> {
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
    return this.#follow();
  }

  async #follow(): Promise<SignInResult> {
    const { signal } = this.#stop;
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
        const { code, remedy, retryAfterMs } = next.errorDetail ?? {};
        throw new SignInFailure(
          remedy ?? "The sign-in didn’t finish. Try again.",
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
    if (url !== undefined && this.#opened !== url && !this.#endsElsewhere(url)) this.#open(url);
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

  #open(url: string): void {
    this.#opened = url;
    this.#openedAt = Date.now();
    this.#app.run(this.#app.call("openUrl", { url }));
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
    return this.#waiting(this.#flow?.message ?? "Getting the sign-in ready…");
  }

  #challenge(asked: Challenge, expectsAnswer: boolean): Children {
    const left = asked.expiresAt ? Date.parse(asked.expiresAt) - Date.now() : undefined;
    if (left !== undefined && left < 0 && expectsAnswer) {
      return ui.statusCard({
        name: "source-auth-expired",
        kind: "info",
        title: "This step expired",
        message: "Go back and start again to get a new one.",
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
          kind: "info",
          title: "Update Omnesis to finish this sign-in",
        });
    }
  }

  #waiting(label: string): UiNode {
    return ui.progress({ name: "source-auth-waiting", label });
  }

  /** A step that goes on by itself once the owner did what it says, somewhere else. */
  #notice(asked: Challenge): Children {
    return [
      this.#waiting(asked.title),
      asked.instructions && prose(this.#app, asked.instructions),
      this.#browserButton(asked, "suggested"),
    ];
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
      kind: "info",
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
    if (this.#endsElsewhere(url)) return this.#handOver(url, instructions, accepts);
    return [
      ui.card(
        { key: "waiting", padded: true },
        ui.progress({
          name: "source-auth-waiting",
          label: title ?? `Allow Omnesis to read ${this.#request.descriptor.name}`,
          detail: instructions ?? "Sign in and approve the access Omnesis asks for.",
        }),
        ui.text({
          tone: "secondary",
          text: "This happens in your browser. Omnesis goes on by itself once you have.",
        }),
        ui.button({
          name: "source-auth-reopen",
          title: "Open the Sign-In Page Again",
          style: "link",
          onActivate: () => this.#open(url),
        }),
      ),
      accepts &&
        Date.now() - this.#openedAt > STUCK_MS && [
          ui.group(
            {
              title: "Did your browser show an error page?",
              description:
                "If the page after you approved doesn’t load, copy the whole address from your browser’s address bar and paste it here.",
            },
            this.#addressRow(),
          ),
          this.#sendAddress(),
        ],
    ];
  }

  /**
   * A sign-in whose last page only loads on the computer that collects: the link goes there, and this
   * step moves on by itself once it is done. The owner can still go on here and carry the address of
   * that last page over.
   */
  #handOver(url: string, instructions: string | null | undefined, accepts: boolean): Children {
    const app = this.#app;
    const computer = deviceName(app, this.#request.deviceId);
    return [
      ui.statusCard({
        name: "source-auth-elsewhere",
        kind: "attention",
        title: `Finish this sign-in on ${computer}`,
        message: `The last page of this sign-in only loads on ${computer}. Open this link in any browser there.`,
        actions: ui.button({
          name: "source-auth-copy-link",
          title: "Copy Link",
          style: "suggested",
          onActivate: () =>
            app.run(
              app.call("copyText", { text: url }).then(() => app.call("toast", { text: "Copied" })),
            ),
        }),
      }),
      instructions && prose(app, instructions),
      this.#waiting(`Waiting for the sign-in to finish on ${computer}…`),
      ui.group(
        {
          title: "Continue here anyway",
          description: `The last page won’t load in ${app.words.thisComputer}’s browser. When you reach it, copy its address${accepts ? ", then paste it here or open it" : " and open it"} in a browser on ${computer}.`,
        },
        ui.button({
          name: "source-auth-open",
          title: `Open the Sign-In Page on ${app.words.thisComputerTitle}`,
          style: "link",
          onActivate: () => this.#open(url),
        }),
        accepts && this.#addressRow(),
      ),
      accepts && this.#sendAddress(),
    ];
  }

  #addressRow(): UiNode {
    return ui.textRow({
      name: "source-auth-answer",
      label: "Address of the page",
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
      ui.group(
        { title: asked.title, description: asked.instructions ?? undefined },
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
      ),
      this.#browserButton(asked, "normal"),
      this.#sendButton(blank),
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
        this.#wrong.set(name, patternHint ?? `Check ${shape.label.toLowerCase()}.`);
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
        await api.send("POST", `${this.#path()}/code`, {
          body: { code: this.#answers.get("url")!.trim() },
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

  #cancel(): void {
    if (this.#flowId === undefined) return;
    const path = `${this.#path()}/cancel`;
    this.#flowId = undefined;
    this.#library.api.send("POST", path).catch(() => {
      // An abandoned sign-in also ends on its own.
    });
  }
}

/** An answer as the kind of value the question declares. */
function typed(kind: string, value: string): string | number | boolean {
  if (kind === "boolean") return value === "true";
  return kind === "number" && value !== "" ? Number(value) : value;
}

/** Whether a provider sends the browser back to the computer it runs on. */
export function returnsToLoopback(authorize: string): boolean {
  const target = URL.parse(authorize)?.searchParams.get("redirect_uri");
  const host = target ? URL.parse(target)?.hostname : undefined;
  return host !== undefined && isLoopback(host);
}
