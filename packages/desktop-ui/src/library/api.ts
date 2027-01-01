// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import * as http from "node:http";
import * as https from "node:https";
import { isLoopback, type LibraryConnection, type Lifecycle } from "../app/lifecycle.js";
import type { z } from "zod";

export class LibraryRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
  }
}

export interface LibraryRequest {
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  /** An event stream is open, though it may still be quiet. */
  readonly onOpen?: () => void;
  /** Sends the owner's session, or no credential, in place of this computer's own. */
  readonly credential?: OwnerCredential | "none";
}

/** A session the library opened for its owner, which some changes need. */
export interface OwnerCredential {
  readonly cookie: string;
  readonly csrfToken: string;
}

export interface LibraryEvent {
  readonly event: string;
  readonly data: string;
  readonly id?: string;
}

const REQUEST_TIMEOUT_MS = 70_000;
const MAX_JSON_BYTES = 32 * 1024 * 1024;

/** Requests that change nothing, so sending one again is safe. */
const RESENDABLE = new Set(["GET", "HEAD"]);

/** The connection ended under a request before any answer came. */
const closedUnderfoot = (error: Error): boolean => {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ECONNRESET" || code === "EPIPE" || code === "ECONNABORTED";
};

/** A refusal some routes give as the reason alone, such as "level-in-use". */
const REASON = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** One path segment or query value. "." and ".." would name another path, so they are refused. */
export function pathPart(value: string): string {
  if (value === "" || value === "." || value === "..") {
    throw new Error("That item can’t be reached by its name.");
  }
  return encodeURIComponent(value);
}

/** Builds a query string from the values that are present. */
export function query(
  values: Readonly<Record<string, string | number | boolean | undefined>>,
): string {
  const parameters = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) parameters.set(name, String(value));
  }
  const text = parameters.toString();
  return text ? `?${text}` : "";
}

/** Whether the library is reached through the lifecycle's proxy on this computer. */
function isProxied({ url }: LibraryConnection): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol === "http:" && isLoopback(hostname);
}

function trustedOrigin(connection: LibraryConnection): URL {
  const origin = new URL(connection.url);
  if (origin.protocol !== "https:" && !isProxied(connection)) {
    throw new Error("Omnesis requires an encrypted connection to your library.");
  }
  if (origin.username || origin.password || origin.search || origin.hash) {
    throw new Error("Omnesis received an invalid library address.");
  }
  return origin;
}

/**
 * Whether a connection leads to the same library as an earlier one. The lifecycle's proxy starts on
 * another port each time, and only the library that gave this computer its device id knows it.
 */
export function continues(earlier: LibraryConnection, connection: LibraryConnection): boolean {
  if (earlier.url === connection.url) return earlier.certificatePEM === connection.certificatePEM;
  return (
    isProxied(earlier) &&
    isProxied(connection) &&
    connection.deviceId !== undefined &&
    earlier.deviceId === connection.deviceId
  );
}

/**
 * Requests to the library this computer is connected to. The connection's certificate is the only
 * one trusted, and no request can leave the library's own address, so its credential never can.
 * Closing it ends every request that is still running.
 *
 * A computer that joined a library elsewhere reaches it through the lifecycle's own proxy on this
 * computer, which encrypts everything on its way and checks the library's certificate. Only that
 * route, which never leaves the computer, may be plain HTTP. The proxy carries this computer's
 * credential and no other, so what goes under the owner's session is sent to the library's own
 * address instead, over a connection the lifecycle has checked.
 */
export class LibraryApi {
  #connection: LibraryConnection;
  #origin: URL;
  /** Keeps connections open between reads. */
  readonly #agent: http.Agent;
  /**
   * Opens a connection for each change. A kept connection may be one the library is closing for
   * having been idle, and a change written to it just then fails unread; unlike a read, it is never
   * sent again, because the library may have carried it out before the connection ended.
   */
  readonly #changes: http.Agent;
  /** Connects to the library's own address, where that is not the one other requests use. */
  readonly #ownAddress: http.Agent | undefined;
  readonly #closed = new AbortController();

  constructor(connection: LibraryConnection, reach?: Lifecycle["reach"]) {
    this.#connection = connection;
    this.#origin = trustedOrigin(connection);
    const agent = (keepAlive: boolean): http.Agent =>
      isProxied(connection)
        ? new http.Agent({ keepAlive })
        : new https.Agent({
            keepAlive,
            ...(connection.certificatePEM ? { ca: connection.certificatePEM } : {}),
          });
    this.#agent = agent(true);
    this.#changes = agent(false);
    if (connection.capture && reach) {
      this.#ownAddress = new http.Agent();
      this.#ownAddress.createConnection = (_, connected) => {
        reach(this.#connection, this.#closed.signal).then(
          (stream) => connected?.(null, stream),
          (error: Error) => connected?.(error, undefined as never),
        );
        return undefined;
      };
    }
  }

  get connection(): LibraryConnection {
    return this.#connection;
  }

  /**
   * Takes another credential for the same library, or the port its proxy on this computer moved to.
   * Requests that run keep theirs.
   */
  renew(connection: LibraryConnection): void {
    if (connection.url !== this.#connection.url && !continues(this.#connection, connection)) {
      throw new Error("Omnesis can’t move an open library to another address.");
    }
    this.#origin = trustedOrigin(connection);
    this.#connection = connection;
  }

  get signal(): AbortSignal {
    return this.#closed.signal;
  }

  /** A page of the library's website for the owner's browser, at the library's own address. */
  webPage(path: string): string {
    return new URL(path, this.connection.capture?.url ?? this.#origin).href;
  }

  close(): void {
    this.#closed.abort();
    this.#agent.destroy();
    this.#changes.destroy();
    this.#ownAddress?.destroy();
  }

  async json<T extends z.ZodType>(
    method: string,
    path: string,
    schema: T,
    options: LibraryRequest = {},
  ): Promise<z.output<T>> {
    const response = await this.open(method, path, "application/json", options);
    return schema.parse(JSON.parse((await readAll(response, MAX_JSON_BYTES)).toString("utf8")));
  }

  /** For a change whose answer carries nothing the caller needs. */
  async send(method: string, path: string, options: LibraryRequest = {}): Promise<void> {
    (await this.open(method, path, "application/json", options)).resume();
  }

  async file(
    path: string,
    options: LibraryRequest & { readonly maxBytes?: number } = {},
  ): Promise<{ mime: string; data: Buffer; name: string | undefined }> {
    const response = await this.open("GET", path, "*/*", options);
    const mime = (response.headers["content-type"] ?? "application/octet-stream").split(";")[0]!;
    const name = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(
      response.headers["content-disposition"] ?? "",
    )?.[1];
    return {
      mime,
      data: await readAll(response, options.maxBytes ?? MAX_JSON_BYTES),
      name: name === undefined ? undefined : decodeURIComponent(name),
    };
  }

  /** The raw answer, for a download written straight to disk. */
  download(path: string, options: LibraryRequest = {}): Promise<http.IncomingMessage> {
    return this.open("GET", path, "*/*", options);
  }

  /** Server-sent events until the library ends the stream or the signal aborts. */
  async *events(
    method: string,
    path: string,
    options: LibraryRequest = {},
  ): AsyncGenerator<LibraryEvent> {
    const response = await this.open(method, path, "text/event-stream", options);
    options.onOpen?.();
    response.setEncoding("utf8");
    let pending = "";
    let event = "message";
    let id: string | undefined;
    let data: string[] = [];
    for await (const chunk of response as AsyncIterable<string>) {
      pending += chunk;
      let end: number;
      while ((end = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, end).replace(/\r$/, "");
        pending = pending.slice(end + 1);
        if (line === "") {
          if (data.length > 0) yield { event, data: data.join("\n"), ...(id ? { id } : {}) };
          event = "message";
          data = [];
          continue;
        }
        const colon = line.indexOf(":");
        if (colon === 0) continue;
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
        else if (field === "id") id = value;
      }
    }
  }

  /** The answer as it starts to arrive, for a caller that needs its headers. */
  open(
    method: string,
    path: string,
    accept: string,
    options: LibraryRequest,
  ): Promise<http.IncomingMessage> {
    const direct = options.credential === undefined ? undefined : this.#ownAddress;
    // The connection made for a direct request is encrypted already.
    const origin = direct
      ? new URL(this.#connection.capture!.url.replace(/^https:/, "http:"))
      : this.#origin;
    const url = new URL(path, origin);
    if (!path.startsWith("/") || url.origin !== origin.origin) {
      return Promise.reject(new Error("Omnesis received an invalid request path."));
    }
    const binary = options.body instanceof Uint8Array;
    const body =
      options.body === undefined
        ? undefined
        : binary
          ? Buffer.from(options.body as Uint8Array)
          : Buffer.from(JSON.stringify(options.body));
    const signal = AbortSignal.any([
      this.#closed.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    const settings: https.RequestOptions = {
      method,
      agent: direct ?? (RESENDABLE.has(method) ? this.#agent : this.#changes),
      signal,
      headers: {
        ...this.#credential(options.credential),
        accept,
        ...(body
          ? {
              "content-type": binary ? "application/octet-stream" : "application/json",
              "content-length": body.length,
            }
          : {}),
        ...options.headers,
      },
    };
    const { request } = url.protocol === "http:" ? http : https;
    const send = (): Promise<http.IncomingMessage> =>
      new Promise((resolve, reject) => {
        let answered = false;
        const outgoing = request(url, settings, (response) => {
          answered = true;
          outgoing.setTimeout(0);
          const status = response.statusCode ?? 0;
          if (status >= 200 && status < 300) {
            resolve(response);
            return;
          }
          readAll(response, 1024 * 1024).then((data) => {
            let refusal: { error?: unknown; code?: unknown; message?: unknown } = {};
            try {
              refusal = JSON.parse(data.toString("utf8")) as typeof refusal;
            } catch {
              // The status says enough.
            }
            const reason = typeof refusal.error === "string" ? refusal.error : undefined;
            const named = reason !== undefined && REASON.test(reason);
            const text = typeof refusal.message === "string" ? refusal.message : undefined;
            const message =
              (named ? text : (reason ?? text)) ??
              `Omnesis could not complete this request (${status}).`;
            const code =
              typeof refusal.code === "string" ? refusal.code : named ? reason : undefined;
            reject(new LibraryRefusal(status, code, message, refusal));
          }, reject);
        });
        // Applies until the answer starts; a stream may then stay quiet for as long as it likes.
        outgoing.setTimeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS, () =>
          outgoing.destroy(new Error("Your library took too long to answer. Try again.")),
        );
        outgoing.on("error", (error) => {
          // The library closes a connection that has waited a few seconds unused. A read
          // written to one just as it closes fails before the library reads it, so it is asked
          // again. Each such failure takes a closed connection out of the pool, and a new
          // connection is never retried, so this ends. Changes never reuse a connection.
          if (
            outgoing.reusedSocket &&
            !answered &&
            RESENDABLE.has(method) &&
            !signal.aborted &&
            closedUnderfoot(error)
          ) {
            send().then(resolve, reject);
          } else reject(error);
        });
        outgoing.end(body);
      });
    return send();
  }

  #credential(credential: LibraryRequest["credential"]): Record<string, string> {
    if (credential === "none") return {};
    if (credential === undefined) return { authorization: `Bearer ${this.connection.token}` };
    return { cookie: credential.cookie, "x-omnesis-csrf": credential.csrfToken };
  }
}

async function readAll(response: http.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) {
      response.destroy();
      throw new Error("The answer from your library is too large.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** True when an error only says that the caller stopped waiting. */
export const isAbort = (error: unknown): boolean =>
  error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
