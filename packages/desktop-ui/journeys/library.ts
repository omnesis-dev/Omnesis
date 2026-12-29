// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

async function ask(
  method: string,
  path: string,
  body?: object | FormData,
  token?: string,
): Promise<Response> {
  const { OMNESIS_GATEWAY_URL: url, OMNESIS_TOKEN: owner } = process.env;
  if (!url || !owner) throw new Error("OMNESIS_GATEWAY_URL and OMNESIS_TOKEN name no library.");
  const response = await fetch(new URL(path, url), {
    method,
    headers: {
      authorization: `Bearer ${token ?? owner}`,
      ...(body && !(body instanceof FormData) && { "content-type": "application/json" }),
    },
    ...(body && { body: body instanceof FormData ? body : JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}.`);
  return response;
}

/**
 * The library of a `library` journey, asked directly: what the application shows is one thing, and
 * what the library did is another.
 */
export const library = {
  async get<T>(path: string, token?: string): Promise<T> {
    return (await (await ask("GET", path, undefined, token)).json()) as T;
  },
  async send<T>(method: string, path: string, body?: object, token?: string): Promise<T> {
    const text = await (await ask(method, path, body, token)).text();
    return (text ? JSON.parse(text) : undefined) as T;
  },
  /** Sends something the way a phone's share sheet does. */
  async share(note: object): Promise<void> {
    const form = new FormData();
    form.set("note", JSON.stringify(note));
    await ask("POST", "/notes/share", form);
  },
};
