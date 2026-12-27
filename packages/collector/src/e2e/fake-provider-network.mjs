// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Preloaded into a sign-in subprocess by a test. Every request it makes over
// https goes to the origin named by this module's `?to=`, which reads the host
// that was meant from `x-meant-for`. Nothing reaches a real provider.

import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";

const to = new URL(new URL(import.meta.url).searchParams.get("to"));
const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.protocol !== "https:") return realFetch(request);
  const headers = new Headers(request.headers);
  headers.set("x-meant-for", url.host);
  const body = ["GET", "HEAD"].includes(request.method) ? undefined : await request.text();
  return realFetch(new URL(url.pathname + url.search, to), {
    method: request.method,
    headers,
    body,
  });
};

https.request = (input, options, callback) => {
  const url = input instanceof URL || typeof input === "string" ? new URL(input) : null;
  const given = url ? (typeof options === "function" ? {} : (options ?? {})) : input;
  const done = url ? (typeof options === "function" ? options : callback) : options;
  const { agent: _agent, protocol: _protocol, ...rest } = given;
  const meantFor = url?.host ?? given.host ?? given.hostname;
  const headers = { ...rest.headers, "x-meant-for": String(meantFor), host: to.host };
  delete headers.Host;
  return http.request(
    {
      ...rest,
      host: to.hostname,
      hostname: to.hostname,
      port: to.port,
      path: url ? url.pathname + url.search : rest.path,
      headers,
    },
    done,
  );
};
https.get = (...args) => {
  const request = https.request(...args);
  request.end();
  return request;
};
syncBuiltinESMExports();
