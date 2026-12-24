// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomBytes } from "node:crypto";

const RETURNS_TO = "http://127.0.0.1:48123/callback";

/**
 * An assistant on the other side of the library: it asks for access with the same sign-in that a
 * real one uses, and has to wait for what its owner decides in the application.
 */
export class VisitingAssistant {
  readonly #library: string;
  readonly #client: string;
  readonly #verifier: string;
  readonly #request: string;
  /** What its sign-in page shows, for its owner to compare. */
  readonly code: string;

  private constructor(
    library: string,
    client: string,
    verifier: string,
    request: string,
    code: string,
  ) {
    this.#library = library;
    this.#client = client;
    this.#verifier = verifier;
    this.#request = request;
    this.code = code;
  }

  /** Asks the library of the journey, which `OMNESIS_GATEWAY_URL` names. */
  static async asks(name: string): Promise<VisitingAssistant> {
    const library = process.env.OMNESIS_GATEWAY_URL;
    if (!library) throw new Error("OMNESIS_GATEWAY_URL does not name the library.");
    const registered = await fetch(new URL("/oauth/register", library), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: name,
        redirect_uris: [RETURNS_TO],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    });
    const { client_id: client } = (await answered(registered, 201).json()) as { client_id: string };
    const verifier = randomBytes(32).toString("base64url");
    const authorize = new URL("/oauth/authorize", library);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: client,
      redirect_uri: RETURNS_TO,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource: new URL("/mcp", library).href,
      scope: "omnesis:access offline_access",
      state: randomBytes(16).toString("base64url"),
    }).toString();
    const started = answered(await fetch(authorize, { redirect: "manual" }), 303);
    const consent = new URL(started.headers.get("location")!, authorize);
    const page = await answered(await fetch(consent), 200).text();
    const code = /data-user-code>([A-Z2-9]{4}-[A-Z2-9]{4})</u.exec(page)?.[1];
    const request = consent.searchParams.get("request");
    if (!code || !request) throw new Error("The sign-in page shows no code.");
    return new VisitingAssistant(library, client, verifier, request, code);
  }

  /** Goes on after the owner's decision and says whether it may use the library. */
  async mayUseLibrary(): Promise<boolean> {
    const complete = new URL("/oauth/authorize/complete", this.#library);
    complete.searchParams.set("request", this.#request);
    const decided = answered(await fetch(complete, { redirect: "manual" }), 303);
    const code = new URL(decided.headers.get("location")!, complete).searchParams.get("code");
    if (!code) return false;
    const exchanged = await fetch(new URL("/oauth/token", this.#library), {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: this.#client,
        redirect_uri: RETURNS_TO,
        code_verifier: this.#verifier,
        resource: new URL("/mcp", this.#library).href,
      }),
    });
    const { access_token: token } = (await answered(exchanged, 200).json()) as {
      access_token: string;
    };
    const greeted = await fetch(new URL("/mcp", this.#library), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "journey", version: "1" },
        },
      }),
    });
    await greeted.body?.cancel();
    return greeted.ok;
  }
}

function answered(response: Response, status: number): Response {
  if (response.status === status) return response;
  throw new Error(`${new URL(response.url).pathname} answered ${response.status}, not ${status}.`);
}
