// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { SyncError } from "@omnesis/types";
import type { FetchLike } from "./tokens.js";

export const PORTABILITY_API = "https://dataportability.googleapis.com/v1";

/** How long after a refused request another may be tried, when Google gives no time. */
const DEFAULT_EXPORT_SPACING_MS = 24 * 60 * 60 * 1000;

type ArchiveState = "IN_PROGRESS" | "COMPLETE" | "FAILED" | "CANCELLED";

export interface ArchiveJobState {
  state: ArchiveState;
  /** Signed download addresses, present once the job is complete. Valid for six hours. */
  urls: string[];
  /** The time the export covers data up to, when Google reports it. */
  exportTime?: string;
}

/** What starting an export came to. */
export type InitiateOutcome =
  | { kind: "started"; jobId: string }
  /** Google already built this same export within the last 24 hours, and still has it. */
  | { kind: "existing"; jobId: string; retryAt: string }
  /** This resource was already exported within the last 24 hours. */
  | { kind: "too-soon"; retryAt: string }
  /** The consent was for a single export, and it has been used. */
  | { kind: "one-time-spent" }
  /** The owner did not grant this resource. */
  | { kind: "not-granted" };

export interface AccessTypes {
  oneTime: string[];
  timeBased: string[];
}

interface GoogleErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{ reason?: string; metadata?: Record<string, string> }>;
  };
}

interface ApiResult {
  status: number;
  body: Record<string, unknown> & GoogleErrorBody;
}

export interface PortabilityClientOptions {
  fetch: FetchLike;
  accessToken: (signal?: AbortSignal) => Promise<string>;
  now: () => Date;
  baseUrl?: string;
}

function errorReason(body: GoogleErrorBody): string | undefined {
  return body.error?.details?.find((detail) => typeof detail.reason === "string")?.reason;
}

function errorMetadata(body: GoogleErrorBody, key: string): string | undefined {
  for (const detail of body.error?.details ?? []) {
    const value = detail.metadata?.[key];
    if (typeof value === "string") return value;
  }
  return undefined;
}

/**
 * The Data Portability API, reduced to the four calls an export cycle makes.
 *
 * Every read of an account's data goes through an archive job: start one,
 * ask after it until it completes, then download what it produced.
 */
export class PortabilityClient {
  private readonly baseUrl: string;

  constructor(private readonly options: PortabilityClientOptions) {
    this.baseUrl = options.baseUrl ?? PORTABILITY_API;
  }

  private async call(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<ApiResult> {
    const token = await this.options.accessToken(signal);
    let response: Response;
    try {
      response = await this.options.fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new SyncError("network", "Google's Data Portability service could not be reached.", {
        cause: err,
      });
    }
    let parsed: ApiResult["body"] = {};
    try {
      parsed = (await response.json()) as ApiResult["body"];
    } catch {
      // An empty or non-JSON body; the status is all there is.
    }
    return { status: response.status, body: parsed };
  }

  /** The failure a response stands for, for every status a caller did not handle itself. */
  private failure(result: ApiResult, doing: string): SyncError {
    const { status, body } = result;
    const said = body.error?.message ? ` Google said: ${body.error.message}` : "";
    if (status === 401) {
      return new SyncError(
        "auth",
        `Google refused the connection while ${doing}. Connect the account again.`,
      );
    }
    if (status === 403) {
      return new SyncError(
        "permission",
        `Google did not allow ${doing}.${said} Check that the Data Portability API is enabled ` +
          "in your Google Cloud project and that this account is eligible.",
      );
    }
    if (status === 429) {
      return new SyncError("rate-limit", `Google limited requests while ${doing}.${said}`, {
        retryAfterMs: 60 * 60 * 1000,
        quota: { kind: "account" },
      });
    }
    if (status >= 500) {
      return new SyncError("transient", `Google answered ${status} while ${doing}.`);
    }
    return new SyncError("unknown", `Google answered ${status} while ${doing}.${said}`);
  }

  /**
   * Start an export of one resource.
   *
   * @param startTime Only activity at or after this time is exported. Omitted
   *   for a first export, which covers everything Google holds.
   */
  async initiate(
    resource: string,
    startTime: string | undefined,
    signal?: AbortSignal,
  ): Promise<InitiateOutcome> {
    const result = await this.call(
      "POST",
      "/portabilityArchive:initiate",
      { resources: [resource], ...(startTime ? { startTime } : {}) },
      signal,
    );
    if (result.status === 200 && typeof result.body.archiveJobId === "string") {
      return { kind: "started", jobId: result.body.archiveJobId };
    }
    const reason = errorReason(result.body);
    const nextAllowed = (): string => {
      const named = errorMetadata(result.body, "timestamp_after_24hrs");
      const parsed = named ? Date.parse(named) : Number.NaN;
      return Number.isFinite(parsed)
        ? new Date(parsed).toISOString()
        : new Date(this.options.now().getTime() + DEFAULT_EXPORT_SPACING_MS).toISOString();
    };
    const existing = errorMetadata(result.body, "job_id");
    if (result.status === 409 && reason === "ALREADY_EXISTS_TIME_BASED" && existing) {
      return { kind: "existing", jobId: existing, retryAt: nextAllowed() };
    }
    if (result.status === 429 && reason === "RESOURCE_EXHAUSTED_ONE_TIME") {
      return { kind: "one-time-spent" };
    }
    if (
      (result.status === 429 || result.body.error?.status === "FAILED_PRECONDITION") &&
      reason === "RESOURCE_EXHAUSTED_TIME_BASED"
    ) {
      return { kind: "too-soon", retryAt: nextAllowed() };
    }
    if (result.status === 403 && result.body.error?.status === "PERMISSION_DENIED") {
      return { kind: "not-granted" };
    }
    throw this.failure(result, `starting the ${resource} export`);
  }

  async jobState(jobId: string, signal?: AbortSignal): Promise<ArchiveJobState> {
    const result = await this.call(
      "GET",
      `/archiveJobs/${encodeURIComponent(jobId)}/portabilityArchiveState`,
      undefined,
      signal,
    );
    if (result.status !== 200) throw this.failure(result, "checking an export");
    const state = result.body.state;
    if (
      state !== "IN_PROGRESS" &&
      state !== "COMPLETE" &&
      state !== "FAILED" &&
      state !== "CANCELLED"
    ) {
      throw new SyncError("unknown", `Google reported an export state this version does not know.`);
    }
    const urls = Array.isArray(result.body.urls)
      ? result.body.urls.filter((url): url is string => typeof url === "string")
      : [];
    const exportTime =
      typeof result.body.exportTime === "string" ? result.body.exportTime : undefined;
    return { state, urls, ...(exportTime ? { exportTime } : {}) };
  }

  /** Ask Google to run a failed export again. Returns the new job's id. */
  async retry(jobId: string, signal?: AbortSignal): Promise<string> {
    const result = await this.call(
      "POST",
      `/archiveJobs/${encodeURIComponent(jobId)}:retry`,
      {},
      signal,
    );
    if (result.status === 200 && typeof result.body.archiveJobId === "string") {
      return result.body.archiveJobId;
    }
    throw this.failure(result, "retrying an export");
  }

  /** Which granted resources allow one export and which allow repeated ones. */
  async accessTypes(signal?: AbortSignal): Promise<AccessTypes> {
    const result = await this.call("POST", "/accessType:check", {}, signal);
    if (result.status !== 200) throw this.failure(result, "reading the kind of access granted");
    const list = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
    return {
      oneTime: list(result.body.oneTimeResources),
      timeBased: list(result.body.timeBasedResources),
    };
  }
}
