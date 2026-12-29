// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Model } from "../runtime/model.js";
import { isAbort, LibraryRefusal, pathPart, type LibraryApi } from "./api.js";
import { followSignals, topics, type Topic } from "./signals.js";
import { withPasskey, type PasskeyPrompt } from "./step-up.js";

/** Who asks: the name its owner sees, and the application it says it is. */
export const agent = z.looseObject({
  displayName: z.string(),
  clientName: z.string().nullish(),
  integrationSlug: z.string().nullish(),
  connectionName: z.string().nullish(),
});
export type Agent = z.infer<typeof agent>;

const heldAnswer = z.looseObject({
  id: z.string(),
  externalAgent: agent.nullish(),
  createdAt: z.number(),
  expiresAt: z.number(),
});
const connectionRequest = z.looseObject({
  id: z.string(),
  clientName: z.string(),
  expiresAt: z.number(),
});
const deviceRequest = z.looseObject({
  requestId: z.string(),
  kind: z.string(),
  name: z.string(),
  status: z.string(),
  verificationCode: z.string(),
  createdAt: z.number().nullish(),
  expiresAt: z.number(),
  signIn: z.string().nullish(),
  signInEmail: z.string().nullish(),
  canTrustSignIn: z.boolean().nullish(),
  rememberByDefault: z.boolean().nullish(),
  otherGoogleAccount: z.boolean().nullish(),
  revokedDevice: z.boolean().nullish(),
  /** The collector on the same computer, which the one approval lets in as well. */
  companion: z.looseObject({ kind: z.string(), name: z.string() }).nullish(),
});
const joinRequest = z.looseObject({
  id: z.string(),
  name: z.string(),
  machine: z.string(),
  os: z.string().nullish(),
  login: z.string(),
  expiresAt: z.string(),
});
const watchRequest = z.looseObject({
  id: z.string(),
  integration: agent,
  interpretedCondition: z.looseObject({ summary: z.string() }),
  revisionId: z.string(),
  revision: z.number(),
  expiresAt: z.number(),
  reviewed: z.boolean().nullish(),
});
const waitingWatch = z.looseObject({
  id: z.string(),
  name: z.string(),
  label: z.string().nullish(),
  instructionsChange: z.looseObject({ id: z.string() }).nullish(),
  awaitingTaskConfirmation: z.boolean().nullish(),
});

export type HeldAnswer = z.infer<typeof heldAnswer>;
export type ConnectionRequest = z.infer<typeof connectionRequest>;
export type DeviceRequest = z.infer<typeof deviceRequest>;
export type JoinRequest = z.infer<typeof joinRequest>;
export type WatchRequest = z.infer<typeof watchRequest>;
export interface WatchChange {
  readonly watchId: string;
  readonly changeId: string;
  readonly name: string;
}
/** A Claude task an assistant named for its watch, which receives nothing until the owner agrees. */
export interface WatchTask {
  readonly watchId: string;
  readonly name: string;
}

/** One request that waits for the owner. The key names it for as long as it waits. */
export type Waiting = { readonly key: string; readonly expiresAt?: number } & (
  | { readonly kind: "connection"; readonly request: ConnectionRequest }
  | { readonly kind: "answer"; readonly request: HeldAnswer }
  | { readonly kind: "watchRequest"; readonly request: WatchRequest }
  | { readonly kind: "watchChange"; readonly request: WatchChange }
  | { readonly kind: "watchTask"; readonly request: WatchTask }
  | { readonly kind: "device"; readonly request: DeviceRequest }
  | { readonly kind: "join"; readonly request: JoinRequest }
);
export type WaitingKind = Waiting["kind"];
export type WaitingFor<K extends WaitingKind> = Extract<Waiting, { readonly kind: K }>;

const topicOf: { readonly [K in WaitingKind]: Topic } = {
  connection: "access",
  answer: "answers",
  watchRequest: "watches",
  watchChange: "watches",
  watchTask: "watches",
  device: "devices",
  join: "devices",
};

const libraryStatus = z.looseObject({
  tailscaleEmbed: z.boolean().nullish(),
  lab: z
    .looseObject({ watches: z.boolean().nullish(), imageUnderstanding: z.boolean().nullish() })
    .nullish(),
  capabilities: z.record(z.string(), z.unknown()).nullish(),
});

/** What the library offers beyond what every version has. */
export interface LibraryFeatures {
  readonly tailscale: boolean;
  readonly watches: boolean;
  readonly imageUnderstanding: boolean;
  has(capability: string): boolean;
}

const noFeatures: LibraryFeatures = {
  tailscale: false,
  watches: false,
  imageUnderstanding: false,
  has: () => false,
};

const POLL_WAITING_MS = 5_000;
const POLL_IDLE_MS = 30_000;
const POLL_WAITING_LIVE_MS = 30_000;
const POLL_IDLE_LIVE_MS = 120_000;
const FEATURES_MS = 60_000;
/** How soon after the earliest request expires the lists are read again. */
const EXPIRY_MARGIN_MS = 500;

/** The request stopped waiting, or no longer says what the owner was shown. */
export class NoLongerWaiting extends Error {
  constructor(readonly reason: "answered" | "changed") {
    super(
      reason === "answered"
        ? "That request was already answered or has expired."
        : "This request changed while you were reading it. Look at it again before you decide.",
    );
  }
}

/**
 * Everything in the library that waits for its owner, on whichever computer the library runs. The
 * library says when a list changed and the list is read again, so a request shows at once and a
 * decision made on another device takes it away here.
 */
export class Approvals extends Model {
  readonly #api: LibraryApi;
  readonly #lists = new Map<Topic, readonly Waiting[]>();
  /** Counts reads and decisions, so an answer that is older than either is not applied. */
  readonly #turns = new Map<Topic, number>();
  readonly #failed = new Set<Topic>();
  readonly #stop = new AbortController();
  #features: LibraryFeatures = noFeatures;
  #featuresRead = 0;
  #featuresFailed = false;
  #live = false;
  #timer: NodeJS.Timeout | undefined;

  constructor(api: LibraryApi) {
    super();
    this.#api = api;
    this.own(() => {
      this.#stop.abort();
      clearTimeout(this.#timer);
    });
  }

  start(): void {
    void followSignals(
      this.#api,
      {
        ready: () => {
          this.#featuresRead = 0;
          void this.refresh();
        },
        changed: (topic) => void this.refresh([topic]),
        health: (live) => {
          this.#live = live;
          this.#schedule();
        },
      },
      this.#stop.signal,
    );
    void this.refresh();
  }

  /** Requests in the order they are shown: the ones an assistant is stuck on first. */
  get waiting(): readonly Waiting[] {
    return (["access", "answers", "watches", "devices"] as const).flatMap(
      (topic) => this.#lists.get(topic) ?? [],
    );
  }

  of<K extends WaitingKind>(kind: K): readonly WaitingFor<K>[] {
    return (this.#lists.get(topicOf[kind]) ?? []).filter(
      (item): item is WaitingFor<K> => item.kind === kind,
    );
  }

  find(key: string): Waiting | undefined {
    return this.waiting.find((item) => item.key === key);
  }

  get count(): number {
    return this.waiting.length;
  }

  /** Whether the list this kind belongs to was read, so an absent request is known to be gone. */
  hasRead(kind: WaitingKind): boolean {
    return this.#lists.has(topicOf[kind]);
  }

  /** The requests could not be checked, so an empty list does not mean that nothing waits. */
  get failed(): boolean {
    return this.#failed.size > 0 || this.#featuresFailed;
  }

  get features(): LibraryFeatures {
    return this.#features;
  }

  async refresh(only: readonly Topic[] = topics): Promise<void> {
    clearTimeout(this.#timer);
    await this.#readFeatures();
    await Promise.all(only.map((topic) => this.#refresh(topic)));
    this.#schedule();
  }

  /** Answers a held answer. An approval releases only the text that was shown. */
  async decideAnswer(id: string, approve: boolean, shown: string): Promise<void> {
    if (approve) {
      const now = heldAnswerText(await this.answer(id));
      if (now.status !== "pending") throw await this.#gone("answers", "answered");
      if (now.text !== shown) throw await this.#gone("answers", "changed");
    }
    const path = `/admin/privacy/approvals/${pathPart(id)}/${approve ? "approve" : "deny"}`;
    await this.#decide("answers", `answer:${id}`, () => this.#api.send("POST", path));
  }

  answer(id: string): Promise<AnswerDetail> {
    return this.#api
      .json(
        "GET",
        `/admin/privacy/approvals/${pathPart(id)}`,
        z.looseObject({ approval: answerDetail }),
      )
      .then(({ approval }) => approval);
  }

  async decideDevice(
    shown: DeviceRequest,
    approve: boolean,
    prompt: PasskeyPrompt,
    trustSignIn?: boolean,
  ): Promise<void> {
    if (approve) {
      const now = (await this.#devices()).find(({ requestId }) => requestId === shown.requestId);
      if (!now) throw await this.#gone("devices", "answered");
      if (!sameDevice(now, shown)) throw await this.#gone("devices", "changed");
    }
    const change = {
      method: "POST",
      path: "/admin/cloud-pairing/decision",
      body: {
        requestId: shown.requestId,
        approve,
        ...(approve && trustSignIn !== undefined ? { trustSignIn } : {}),
        // The page said that its collector joins as well.
        ...(approve && shown.companion ? { companion: true } : {}),
      },
    };
    await this.#decide("devices", `device:${shown.requestId}`, () =>
      withPasskey(this.#api, change, prompt, (headers) =>
        this.#api.send(change.method, change.path, { body: change.body, headers }),
      ),
    );
  }

  async decideJoin(shown: JoinRequest, approve: boolean, prompt: PasskeyPrompt): Promise<void> {
    if (approve) {
      const now = (await this.#joins()).find(({ id }) => id === shown.id);
      if (!now) throw await this.#gone("devices", "answered");
      const same = now.name === shown.name && now.machine === shown.machine;
      if (!same || now.login !== shown.login) throw await this.#gone("devices", "changed");
    }
    const change = {
      method: "POST",
      path: `/admin/tailscale/join-requests/${pathPart(shown.id)}/decision`,
      body: { approve },
    };
    await this.#decide("devices", `join:${shown.id}`, () =>
      withPasskey(this.#api, change, prompt, (headers) =>
        this.#api.send(change.method, change.path, { body: change.body, headers }),
      ),
    );
  }

  /** Runs a decision, and takes its request away as soon as the library has accepted it. */
  async decide(item: Waiting, work: () => Promise<void>): Promise<void> {
    await this.#decide(topicOf[item.kind], item.key, work);
  }

  async #decide(topic: Topic, key: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      // Whatever went wrong, the list says what still waits.
      await this.#refresh(topic);
      const gone = error instanceof LibraryRefusal && [404, 409, 410].includes(error.status);
      if (gone && !this.find(key)) throw new NoLongerWaiting("answered");
      throw error;
    }
    this.#turns.set(topic, (this.#turns.get(topic) ?? 0) + 1);
    const list = this.#lists.get(topic);
    if (list) {
      this.#lists.set(
        topic,
        list.filter((item) => item.key !== key),
      );
    }
    this.changed();
    void this.refresh([topic]);
  }

  async #gone(topic: Topic, reason: NoLongerWaiting["reason"]): Promise<NoLongerWaiting> {
    await this.#refresh(topic);
    return new NoLongerWaiting(reason);
  }

  async #refresh(topic: Topic): Promise<void> {
    const turn = (this.#turns.get(topic) ?? 0) + 1;
    this.#turns.set(topic, turn);
    try {
      const list = await this.#read(topic);
      if (this.disposed || this.#turns.get(topic) !== turn) return;
      this.#lists.set(topic, list);
      this.#failed.delete(topic);
    } catch (error) {
      if (this.disposed || isAbort(error) || this.#turns.get(topic) !== turn) return;
      this.#failed.add(topic);
    }
    this.changed();
  }

  async #read(topic: Topic): Promise<readonly Waiting[]> {
    switch (topic) {
      case "answers": {
        const { approvals } = await this.#api.json(
          "GET",
          "/admin/privacy/approvals?status=pending&limit=50",
          z.looseObject({ approvals: z.array(heldAnswer) }),
        );
        return approvals.map((request) => item("answer", request.id, request, request.expiresAt));
      }
      case "access": {
        const { pendingRequests } = await this.#pendingAccess();
        return pendingRequests.map((request) =>
          item("connection", request.id, request, request.expiresAt),
        );
      }
      case "devices": {
        const [devices, joins] = await Promise.all([this.#devices(), this.#joins()]);
        return [
          ...devices.map((request) =>
            item("device", request.requestId, request, request.expiresAt),
          ),
          ...joins.map((request) =>
            item("join", request.id, request, new Date(request.expiresAt).getTime()),
          ),
        ];
      }
      case "watches":
        return this.#features.watches ? this.#watches() : [];
    }
  }

  async #pendingAccess() {
    const schema = z.looseObject({
      pendingRequests: z
        .array(connectionRequest)
        .nullish()
        .transform((list) => list ?? []),
    });
    try {
      return await this.#api.json("GET", "/portal/api/access/pending", schema);
    } catch (error) {
      if (!(error instanceof LibraryRefusal) || error.status !== 404) throw error;
      return this.#api.json("GET", "/admin/access", schema);
    }
  }

  async #devices(): Promise<DeviceRequest[]> {
    try {
      const { items } = await this.#api.json(
        "GET",
        "/admin/cloud-pairing/requests",
        z.looseObject({ items: z.array(deviceRequest) }),
      );
      return items.filter(({ status }) => status === "pending" || status === "approving");
    } catch (error) {
      // A library without an account has no such requests.
      if (error instanceof LibraryRefusal && error.status === 404) return [];
      throw error;
    }
  }

  async #joins(): Promise<JoinRequest[]> {
    if (!this.#features.tailscale) return [];
    const { requests } = await this.#api.json(
      "GET",
      "/admin/tailscale/join-requests",
      z.looseObject({ requests: z.array(joinRequest) }),
    );
    return requests;
  }

  async #watches(): Promise<Waiting[]> {
    const [{ approvals }, decisions] = await Promise.all([
      this.#api.json(
        "GET",
        "/admin/privacy/subscription-approvals?status=pending&limit=50",
        z.looseObject({ approvals: z.array(watchRequest) }),
      ),
      this.#watchDecisions(),
    ]);
    return [
      ...approvals.map((request) => item("watchRequest", request.id, request, request.expiresAt)),
      ...decisions,
    ];
  }

  /** What waits on watches that already exist. */
  async #watchDecisions(): Promise<Waiting[]> {
    const decisions = await this.#api
      .json(
        "GET",
        "/admin/watch/pending-decisions",
        z.looseObject({
          instructionChanges: z.number(),
          taskConfirmations: z.number().nullish(),
          watchIds: z.array(z.string()),
        }),
      )
      .catch((error: unknown) => {
        // A library that does not count them is asked for its watches directly.
        if (error instanceof LibraryRefusal && error.status === 404) return undefined;
        throw error;
      });
    if (decisions && decisions.instructionChanges === 0 && !decisions.taskConfirmations) return [];
    const { watches } = await this.#api.json(
      "GET",
      "/admin/watch/watches",
      z.looseObject({ watches: z.array(waitingWatch) }),
    );
    return watches.flatMap((watch) => {
      const { id: watchId, instructionsChange: change } = watch;
      if (decisions && !decisions.watchIds.includes(watchId)) return [];
      const name = watch.label ?? watch.name;
      return [
        // A change that replaced another is another request.
        ...(change
          ? [
              item("watchChange", `${watchId}/${change.id}`, {
                watchId,
                changeId: change.id,
                name,
              }),
            ]
          : []),
        ...(watch.awaitingTaskConfirmation ? [item("watchTask", watchId, { watchId, name })] : []),
      ];
    });
  }

  async #readFeatures(): Promise<void> {
    if (Date.now() - this.#featuresRead < FEATURES_MS) return;
    try {
      const status = await this.#api.json("GET", "/status", libraryStatus);
      const capabilities = status.capabilities ?? {};
      this.#featuresRead = Date.now();
      this.#featuresFailed = false;
      this.#features = {
        tailscale: status.tailscaleEmbed === true,
        watches: status.lab?.watches === true,
        imageUnderstanding: status.lab?.imageUnderstanding === true,
        has: (capability) => Object.hasOwn(capabilities, capability),
      };
    } catch (error) {
      // The features known before stay in force. Without any, some requests were never looked for.
      if (!isAbort(error) && this.#features === noFeatures) this.#featuresFailed = true;
    }
  }

  /** Reads again when a request expires, and now and then in case a signal was missed. */
  #schedule(): void {
    if (this.disposed) return;
    clearTimeout(this.#timer);
    const waits = this.count > 0;
    const interval = this.#live
      ? waits
        ? POLL_WAITING_LIVE_MS
        : POLL_IDLE_LIVE_MS
      : waits
        ? POLL_WAITING_MS
        : POLL_IDLE_MS;
    const now = Date.now();
    const expiries = this.waiting
      .map(({ expiresAt }) => (expiresAt ?? Infinity) - now + EXPIRY_MARGIN_MS)
      // One already past by this clock still waits by the library's.
      .filter((left) => left > EXPIRY_MARGIN_MS);
    this.#timer = setTimeout(() => void this.refresh(), Math.min(interval, ...expiries));
  }
}

const sameDevice = (now: DeviceRequest, shown: DeviceRequest): boolean =>
  (
    [
      "kind",
      "name",
      "verificationCode",
      "signIn",
      "signInEmail",
      "otherGoogleAccount",
      "canTrustSignIn",
      "revokedDevice",
    ] as const
  ).every((field) => (now[field] ?? undefined) === (shown[field] ?? undefined)) &&
  now.companion?.name === shown.companion?.name;

/** A request under the key it waits by. */
export function item<K extends WaitingKind>(
  kind: K,
  id: string,
  request: WaitingFor<K>["request"],
  expiresAt?: number,
): WaitingFor<K> {
  return {
    kind,
    key: `${kind}:${id}`,
    request,
    ...(expiresAt === undefined ? {} : { expiresAt }),
  } as WaitingFor<K>;
}

export const citation = z.looseObject({
  documentId: z.string(),
  sourceType: z.string(),
  title: z.string().nullish(),
  timestamp: z.string().nullish(),
  sourceUrl: z.string().nullish(),
  appUrl: z.string().nullish(),
});
export type Citation = z.infer<typeof citation>;

const answerDetail = z.looseObject({
  ...heldAnswer.shape,
  status: z.string(),
  question: z.string(),
  candidateAnswer: z.string().nullish(),
  candidateCitations: z
    .array(citation)
    .nullish()
    .transform((list) => list ?? []),
  review: z
    .looseObject({
      policyFamilyId: z.string().nullish(),
      policyFamilyName: z.string().nullish(),
    })
    .nullish(),
});
export type AnswerDetail = z.infer<typeof answerDetail>;

/** What an approval would release, as one text to compare with what was shown. */
export function heldAnswerText(detail: AnswerDetail): { status: string; text: string } {
  const { status, question, candidateAnswer, candidateCitations, externalAgent } = detail;
  return {
    status,
    text: JSON.stringify([
      externalAgent?.displayName,
      question,
      candidateAnswer,
      candidateCitations.map((source) => [
        source.documentId,
        source.title,
        source.timestamp,
        source.sourceUrl,
        source.appUrl,
      ]),
    ]),
  };
}
