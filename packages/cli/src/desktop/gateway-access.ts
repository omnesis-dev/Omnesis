// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFile } from "node:fs/promises";
import { request } from "node:https";
import { join } from "node:path";
import { readTokenFile } from "@omnesis/core";
import { readDesktopRuntime } from "./runtime-state.js";
import type { DesktopProfile } from "./environment.js";

export interface DesktopConnection {
  url: string;
  token: string;
  certificatePEM: string;
}

export async function readDesktopConnection(profile: DesktopProfile): Promise<DesktopConnection> {
  const runtime = await readDesktopRuntime(profile);
  const token = readTokenFile(profile.configDir);
  if (!runtime || !token) throw new Error("The private library is still starting");
  return {
    url: `https://localhost:${runtime.port}`,
    token,
    certificatePEM: await readFile(join(profile.configDir, "tls", "cert.pem"), "utf8"),
  };
}

/** A non-2xx answer; the private log gets the route, status and machine code, never the body. */
export class DesktopGatewayRefusal extends Error {
  constructor(
    method: string,
    path: string,
    readonly status: number | undefined,
    readonly code: string | undefined,
  ) {
    super(
      `The local gateway refused the request: ${method} ${path.split("?")[0]} answered ${status ?? "no status"}${code ? ` (${code})` : ""}`,
    );
  }
}

/** How long one request to the local gateway may take before it is abandoned. */
export const DESKTOP_GATEWAY_REQUEST_TIMEOUT_MS = 15_000;

/**
 * The local gateway did not answer within the request budget. It names the
 * request, so a failure says which of several calls was slow; the gateway may
 * still be working on it.
 */
export class DesktopGatewayTimeout extends Error {
  constructor(
    method: string,
    path: string,
    readonly timeoutMs: number,
  ) {
    super(`The local gateway did not answer ${method} ${path.split("?")[0]} within ${timeoutMs}ms`);
    this.name = "DesktopGatewayTimeout";
  }
}

/** Only the app-owned loopback endpoint receives this installation's credential. */
export async function requestDesktopGateway(
  profile: DesktopProfile,
  path: string,
  options: {
    method?: "GET" | "POST" | "PATCH" | "DELETE";
    body?: unknown;
    signal?: AbortSignal;
    /** Defaults to {@link DESKTOP_GATEWAY_REQUEST_TIMEOUT_MS}. */
    timeoutMs?: number;
  } = {},
): Promise<unknown> {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    /[\r\n]/.test(path)
  ) {
    throw new Error("Invalid local gateway request path");
  }
  const runtime = await readDesktopRuntime(profile);
  if (!runtime) throw new Error("The private library is still starting");
  const ca = await readFile(join(profile.configDir, "tls", "cert.pem"), "utf8");
  const token = readTokenFile(profile.configDir);
  if (!token && path !== "/health") throw new Error("The private library is still starting");
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  const method = options.method ?? "GET";
  const timeoutMs = options.timeoutMs ?? DESKTOP_GATEWAY_REQUEST_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([options.signal ?? new AbortController().signal, timeout]);
  return new Promise((resolve, reject) => {
    // A caller's own cancellation stays an AbortError; only the budget running
    // out becomes a timeout that names the request.
    const fail = (error: unknown) =>
      reject(
        timeout.aborted && !options.signal?.aborted
          ? new DesktopGatewayTimeout(method, path, timeoutMs)
          : error,
      );
    const req = request(
      {
        hostname: "127.0.0.1",
        servername: "localhost",
        port: runtime.port,
        path,
        method,
        ca,
        rejectUnauthorized: true,
        signal,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body
            ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) }
            : {}),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("error", fail);
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 8 * 1024 * 1024) {
            req.destroy(new Error("The local gateway response is too large"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          if (
            response.statusCode === undefined ||
            response.statusCode < 200 ||
            response.statusCode >= 300
          ) {
            reject(
              new DesktopGatewayRefusal(
                method,
                path,
                response.statusCode,
                gatewayErrorCode(chunks),
              ),
            );
            return;
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(new Error("The local gateway returned an invalid response"));
          }
        });
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}

/** The gateway's machine-readable error code; never its message or other content. */
function gatewayErrorCode(chunks: Buffer[]): string | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object") return undefined;
    const nested = "error" in parsed ? (parsed as { error: unknown }).error : undefined;
    const code =
      "code" in parsed
        ? (parsed as { code: unknown }).code
        : nested && typeof nested === "object" && "code" in nested
          ? (nested as { code: unknown }).code
          : nested;
    return typeof code === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}
