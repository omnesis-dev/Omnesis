// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { request } from "node:https";
import { isIP } from "node:net";
import {
  DEFAULT_WEB_CAPTURE_RULES,
  EMPTY_WEB_CAPTURE_SETTINGS,
  judgeCaptureUrl,
} from "@omnesis/provider-web/capture-policy";
import { redactShapedSecrets } from "@omnesis/provider-web/redact-secrets";
import {
  allPubliclyRoutable,
  defaultPublicFetchDependencies,
  type ResolvedAddress,
} from "../access/public-json-fetch.js";
import { isCameraRaw, isExcludedFileName } from "../shares/file-policy.js";
import { pinnedLookup } from "../pinned-lookup.js";
import { linkedInPost } from "./identity.js";

/** A policy refusal is different from an unreachable site in the share receipt. */
export class Refused extends Error {
  constructor() {
    super("Link is not eligible for enrichment");
  }
}

const builtInPolicy = {
  ...EMPTY_WEB_CAPTURE_SETTINGS,
  updatedAt: "",
  ownedDomains: [],
  rules: DEFAULT_WEB_CAPTURE_RULES,
  removedPages: [],
  removedPagesTruncated: false,
};
// Direct messages, meeting rooms and booking management links can confer
// private access even when the URL contains no recognisable bearer token.
const privateService =
  /(?:^|\.)(?:teams\.live\.com|teams\.cloud\.microsoft|meet\.google\.com|zoom\.us|webex\.com|signal\.me|signal\.group|wa\.me|chat\.whatsapp\.com|chat\.google\.com|slack\.com|discord\.gg|genius\.com|azlyrics\.com|musixmatch\.com)$/i;
const booking =
  /(?:^|[./?&#=_;-])(?:manage(?:[-_]?(?:my)?[-_]?)?(?:bookings?|reservations?|trip)|check[-_]?in|boarding[-_]?pass|booking[-_]?(?:confirmation|reference|code|number|details)|reservations?|my[-_]?trips?|booking\/manage|lyrics?)(?:$|[./?&#=_;-])/i;
const action =
  /(?:^|[./?&#=_;-])(?:unsubscribe|unsub|resubscribe|optout|opt-out|activate|authenticate|authorize|approve|confirm|accept|decline|cancel|delete|disconnect|remove|redeem|rsvp|magic|verify|verification|reset|recover|password|invite|invitation|oauth2?|sso|logout|login|signin|connect-account|change-email|checkout|billing|payment|manage-booking|join|webhook|hooks|trigger|signout)(?:$|[./?&#=_;-])/i;
const credential =
  /(?:auth|token|session|passwd|password|secret|credential|signature|api.?key|^key$|^sig$|^hmac$|^secret$|^sid$|^code$|^pin$|nonce|otp|saml|^jwt$|x-amz-|x-goog-|^redirect|^return|^target$|^url$|^state$|^pnr$|^locator$|^record[-_]?locator$|^(?:booking|reservation|confirmation|ticket|passenger|order)[-_]?(?:id|number|ref|reference|code)$|^last[-_]?name$)/i;

/** Interpret escaped paths before evaluating action and credential indicators. */
function decoded(input: string): string {
  let value = input;
  for (let pass = 0; pass < 3; pass++) {
    if (!/%[\da-f]{2}/i.test(value)) return value;
    try {
      value = decodeURIComponent(value);
    } catch {
      throw new Refused();
    }
  }
  if (/%[\da-f]{2}/i.test(value)) throw new Refused();
  return value;
}

function checkOrigin(url: URL): void {
  const host = url.hostname;
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    host.length > 253 ||
    !host.includes(".") ||
    isIP(host) ||
    !host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /\.(?:local|localhost|home|internal|lan|onion|arpa|localdomain|corp|intranet|ts\.net)$/i.test(
      host,
    )
  )
    throw new Refused();
}

// Reject named streams, recordings and RAW files before the first connection.
// Headers provide a second opportunity for download endpoints without a name.
function excludedName(name: string): boolean {
  return (
    isExcludedFileName(name) ||
    /\.(?:mp3|mp2|m4a|m4b|aac|flac|wav|ogg|oga|opus|aiff?|wma|amr|m3u8?|mpd|m4s|m2v|ts)$/i.test(
      name,
    )
  );
}

function excludedDisposition(header: string | undefined): boolean {
  if (!header) return false;
  try {
    return decoded(header)
      .split(/[;"']/)
      .some((field) => excludedName(field.trim()));
  } catch {
    return true;
  }
}

/** A text MIME label alone is insufficient for user-controlled resources. */
export function checkText(body: Buffer): void {
  const head = body.subarray(0, 16).toString("latin1");
  if (
    body.includes(0) ||
    isCameraRaw(body) ||
    ["\x1aE\xdf\xa3", "FLV\x01", "OggS", "fLaC", "ID3\x02", "ID3\x03", "ID3\x04"].some((prefix) =>
      head.startsWith(prefix),
    ) ||
    /^(?:....ftyp|RIFF....(?:AVI |WAVE))/s.test(head)
  )
    throw new Refused();
}

/** Check before DNS, even for redirected, headless and short-link requests. */
export function checkPage(url: URL): void {
  checkOrigin(url);
  if (url.href.length > 4096) throw new Refused();
  const visible = decoded(url.href);
  // Only exempt a known multiword slug. The query and fragment are still
  // checked for opaque tokens, as are all other hosts and paths.
  const opaque = linkedInPost(url) ? decoded(url.search + url.hash) : visible;
  if (
    excludedName(decoded(url.pathname).split(/[;?#]/, 1)[0]!.replace(/\/+$/, "")) ||
    (/(^|\.)vimeo\.com$/.test(url.hostname) &&
      (url.searchParams.has("h") || /^\/(?:video\/)?\d+\/[\w-]+\/?$/.test(url.pathname))) ||
    privateService.test(url.hostname) ||
    booking.test(visible) ||
    action.test(visible) ||
    /[\p{Cc}\\]/u.test(visible) ||
    redactShapedSecrets(visible) !== visible ||
    !judgeCaptureUrl(builtInPolicy, url.href, { gatewayHosts: [], now: Date.now() }).allowed ||
    /(?:^|[?&#;])[^?&#;=]*(?:token|signature|secret|session|credential|password)=/i.test(visible) ||
    /(?:^|[/?&#=])[A-Za-z\d_~-]{48,}(?:$|[/?&#=])/.test(opaque)
  )
    throw new Refused();
  // Some SPA and redirect handlers parse their own escaped query strings.
  for (const pair of visible.split(/[?#&;]/).slice(1)) {
    const key = pair.split("=", 1)[0]!;
    if (credential.test(key)) throw new Refused();
  }
  for (const [key, value] of url.searchParams) {
    const field = decoded(key),
      content = decoded(value).trim();
    if (
      credential.test(field) ||
      /:\/\//.test(content) ||
      excludedName(content) ||
      (/^(?:format|ext|extension|fm|type)$/i.test(field) && excludedName("file." + content))
    )
      throw new Refused();
  }
}

export type Resolve = typeof defaultPublicFetchDependencies.resolve;

export async function pin(
  host: string,
  signal: AbortSignal,
  resolve: Resolve = defaultPublicFetchDependencies.resolve,
): Promise<ResolvedAddress> {
  signal.throwIfAborted();
  const addresses = await new Promise<ResolvedAddress[]>((accept, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    resolve(host)
      .then(accept, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
  signal.throwIfAborted();
  // Only global unicast IPv6. Reject transition addresses even when the
  // system resolver returns a deprecated representation of an IPv4 literal.
  if (
    !allPubliclyRoutable(addresses) ||
    addresses.some(({ address, family }) =>
      family === 6
        ? !/^[23][a-f\d]{3}:/i.test(address) || address.includes("%")
        : address === "168.63.129.16",
    )
  )
    throw new Refused();
  return addresses.find((a) => a.family === 4) ?? addresses[0]!;
}

export interface RequestLimits {
  signal: AbortSignal;
  /** Return zero to decline a MIME type before reading the response. */
  limit: (type: string) => number;
  /** Further constrain requests, or narrow the supported signed endpoints. */
  check?: (url: URL) => void;
}
export interface Resource {
  url: URL;
  type: string;
  body: Buffer;
}

async function get(
  url: URL,
  address: ResolvedAddress,
  limits: RequestLimits,
): Promise<Resource | URL> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        agent: false,
        rejectUnauthorized: true,
        lookup: pinnedLookup(address),
        signal: limits.signal,
        headers: { "Accept-Encoding": "identity", "User-Agent": "Omnesis/1 (link preview)" },
      },
      (response) => {
        const status = response.statusCode;
        const { location } = response.headers;
        if (
          status &&
          [301, 302, 303, 307, 308].includes(status) &&
          location &&
          URL.canParse(location, url)
        ) {
          response.destroy();
          resolve(new URL(location, url));
          return;
        }
        const type = response.headers["content-type"]?.split(";", 1)[0]?.toLowerCase().trim() ?? "";
        if (excludedDisposition(response.headers["content-disposition"])) {
          response.destroy();
          reject(new Refused());
          return;
        }
        const limit = limits.limit(type);
        if (
          status !== 200 ||
          !limit ||
          Number(response.headers["content-length"]) > limit ||
          (response.headers["content-encoding"] ?? "identity") !== "identity"
        ) {
          response.destroy();
          reject(new Error("Unsupported link response"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          // Bound per-chunk object overhead even with one-byte transfer frames.
          if (size > limit || chunks.length >= 16_384) {
            response.destroy(new Error("Link exceeds size limit"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => resolve({ body: Buffer.concat(chunks), type, url }));
      },
    );
    req.on("error", reject);
    req.setTimeout(8000, () => req.destroy(new Error("Link request timed out")));
    req.end();
  });
}

export type ReadPublic = (url: URL, limits: RequestLimits) => Promise<Resource>;

/** Never reuse a connection or a previous DNS verdict on a new request. */
export async function readPublic(
  start: URL,
  limits: RequestLimits,
  transport = { get, resolve: defaultPublicFetchDependencies.resolve },
): Promise<Resource> {
  let url = new URL(start);
  for (let step = 0; step <= 4; step++) {
    checkOrigin(url);
    (limits.check ?? checkPage)(url);
    if (linkedInPost(url)) {
      for (const key of [
        "rcm",
        "trk",
        "utm_source",
        "utm_medium",
        "utm_campaign",
        "utm_content",
        "utm_term",
      ])
        url.searchParams.delete(key);
    }
    url.hash = "";
    const address = await pin(url.hostname, limits.signal, transport.resolve);
    const result = await transport.get(url, address, limits);
    if (!(result instanceof URL)) return result;
    url = result;
  }
  throw new Refused();
}
