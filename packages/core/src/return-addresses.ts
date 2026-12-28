// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The addresses a provider's sign-in may end on, and which one a sign-in uses.
 *
 * A provider sends the browser back only to addresses its user registered
 * there. Setup therefore lists every address this install could use, the user
 * registers them, and the list is saved with the credentials: a later sign-in
 * uses nothing that is not on it. Credentials saved without a list keep the one
 * address their provider always used.
 *
 * `presentReturnAddresses` writes the list into the setup steps, on the gateway,
 * which knows its own addresses and whether this install offers the list.
 * `chooseReturn` picks from the saved list, on the collector.
 */

import { DEFAULT_SIGN_IN_PAGE, normalizeSignInPage } from "./sign-in-return.js";
import type { SerializedProviderCredentialsSpec } from "./credentials.js";

/** The credentials field holding the addresses the user was asked to register. */
export const RETURN_ADDRESSES_FIELD = "return_addresses";
/** Those of them the user turned down before another one brought a sign-in back. Kept beside the list. */
export const PASSED_OVER_ADDRESSES_FIELD = "return_addresses_passed_over";
/** Where the gateway takes a provider's redirect. */
export const GATEWAY_RETURN_PATH = "/oauth/callback";

export interface ProviderReturnAddresses {
  /** The address on the collector's own computer. */
  localhost: string;
  /**
   * What the provider's console takes: a list of whole addresses, or one host
   * name that every address must be on. A provider that takes one name accepts
   * `localhost` besides it.
   */
  takes: "list" | "domain";
}

const SIGN_IN_PAGE_HOST = new URL(DEFAULT_SIGN_IN_PAGE).hostname;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** The gateway's own return address on `origin`. */
export function gatewayReturnAddress(origin: string): string {
  return `${origin.replace(/\/+$/u, "")}${GATEWAY_RETURN_PATH}`;
}

/**
 * Whether a provider would register an address on `origin`: https on a name
 * from the public DNS. Providers refuse raw IP addresses and names that exist
 * only on a home network.
 */
export function isRegistrableOrigin(origin: string): boolean {
  const url = parseUrl(origin);
  if (!url || url.protocol !== "https:" || url.origin !== origin) return false;
  const host = url.hostname;
  if (host.startsWith("[") || /^[\d.]+$/u.test(host) || !host.includes(".")) return false;
  return !/\.(local|localhost|lan|home|internal|intranet|home\.arpa)$/u.test(host);
}

/**
 * The part of a host name a consent screen lists as the app's domain: the last
 * two labels, or three where the last two are shared by unrelated owners.
 */
export function registrableDomain(host: string): string {
  const labels = host.split(".");
  const shared =
    host.endsWith(".ts.net") || /\.(co|com|org|net|gov|ac|edu|or|ne|go|gob)\.[a-z]{2}$/u.test(host);
  return labels.slice(shared ? -3 : -2).join(".");
}

const code = (value: string) => `\`${value}\``;

/** Values to copy, one per line. */
const lines = (values: readonly string[]) => values.map(code).join("\n");

/**
 * `spec` as a client gets it. With `gatewayOrigins`, the steps that have a
 * `template` show it with the return addresses written in, and a field saves
 * them. With `null` the install offers no list, so every step keeps its own
 * text and nothing is saved. Unchanged for a provider that registers none.
 *
 * Tokens in a template: `{returnAddresses}`, one address per line;
 * `{returnDomains}`, their domains, one per line; `{returnDomain}`, the one
 * host name suggested to a provider that takes one.
 */
export function presentReturnAddresses(
  spec: SerializedProviderCredentialsSpec,
  gatewayOrigins: readonly string[] | null,
): SerializedProviderCredentialsSpec {
  const { returnAddresses, ...shown } = spec;
  if (!returnAddresses) return spec;
  if (!gatewayOrigins) {
    const steps = spec.wizard.steps.map(
      ({ template: _template, choose: _choose, ...step }) => step,
    );
    return { ...shown, wizard: { ...spec.wizard, steps } };
  }
  const origins = [...new Set(gatewayOrigins)].filter(isRegistrableOrigin);
  const addresses = [
    returnAddresses.localhost,
    ...origins.map(gatewayReturnAddress),
    DEFAULT_SIGN_IN_PAGE,
  ];
  const hosts = [...new Set(origins.map((origin) => new URL(origin).hostname))];
  const domain = hosts[0] ?? SIGN_IN_PAGE_HOST;
  const domains = [...new Set([...hosts, SIGN_IN_PAGE_HOST].map(registrableDomain))];
  const written = (template: string) =>
    template
      .replaceAll("{returnAddresses}", lines(addresses))
      .replaceAll("{returnDomains}", lines(domains))
      .replaceAll("{returnDomain}", domain);

  const common = { name: RETURN_ADDRESSES_FIELD, required: false, hidden: true };
  const field =
    returnAddresses.takes === "list"
      ? { ...common, label: "Return addresses", default: addresses.join(" ") }
      : {
          ...common,
          label: "Callback domain",
          default: domain,
          options: [
            ...hosts.map((host) => ({ value: host, label: `${host} (your gateway)` })),
            { value: SIGN_IN_PAGE_HOST, label: `${SIGN_IN_PAGE_HOST} (the Omnesis sign-in page)` },
            { value: "localhost", label: "localhost (a browser on the collector’s computer only)" },
          ],
        };
  return {
    ...shown,
    fields: [...spec.fields, field],
    wizard: {
      ...spec.wizard,
      steps: spec.wizard.steps.map(({ template, ...step }) =>
        template === undefined ? step : { ...step, body: written(template) },
      ),
    },
  };
}

// ── Choosing one ───────────────────────────────────────────────────────

/** Where one sign-in ends. */
export type SignInReturnTo =
  { via: "loopback" } | { via: "gateway"; redirectUri: string } | { via: "page"; page: string };

/** What the gateway and the client say about the browser a sign-in happens in. */
export interface ReturnOptions {
  /**
   * What becomes of a redirect to `localhost`: the browser is on the
   * collector's computer (`here`), the client catches it (`caught`), or the
   * user has to copy the address it stops on (`paste`).
   */
  localhost: "here" | "caught" | "paste";
  /** Whether the client can open a sign-in through the sign-in page. */
  page: boolean;
  /** Origins of the gateway this browser is expected to reach, the best first. */
  gateways: string[];
  /** The ways the user has already turned down, as `otherWay` named them. */
  skip: string[];
}

/** One way a sign-in can come back, as a client lists them for the user to pick from. */
export interface ReturnWay {
  via: SignInReturnTo["via"];
  /** The registered address the browser ends on. */
  address: string;
  /** What a client sends as `returns.skip` to start over on this way. */
  skip: string[];
  /** The way this sign-in uses. */
  current?: boolean;
  /** Turned down before another way brought an earlier sign-in back. */
  passedOver?: boolean;
}

export interface ReturnChoice {
  returnTo: SignInReturnTo;
  /** The `skip` that leads to the next way, when there is another one to try. */
  otherWay?: string[];
  /** Every way this sign-in could use, in the order they are tried, when there are several. */
  ways?: ReturnWay[];
}

/** The name of a way in `skip`, and of an address among those passed over. */
export function returnName(returnTo: SignInReturnTo): string {
  if (returnTo.via === "gateway") return returnTo.redirectUri;
  return returnTo.via === "page" ? returnTo.page : "localhost";
}

/**
 * The way back for one sign-in, from the addresses the user registered.
 *
 * A client that catches `localhost` uses it first: nothing else has to be
 * reachable. Otherwise the gateway's own address comes before the sign-in page,
 * and `localhost` comes last where the user would have to paste, or before the
 * page on the collector's own computer. Among the gateway's addresses and the
 * page, one that was passed over before goes last.
 *
 * `localhostAddress` is the provider's address on the collector's computer.
 */
export function chooseReturn(
  registered: string,
  passedOver: string,
  options: ReturnOptions,
  localhostAddress: string,
): ReturnChoice {
  const entries = words(registered);
  const isRegistered = (address: string) =>
    entries.includes(address) || entries.includes(new URL(address).hostname);

  const gateways = [...new Set(options.gateways.map(gatewayReturnAddress))]
    .filter((address) => parseUrl(address) !== null && isRegistered(address))
    .map((redirectUri): SignInReturnTo => ({ via: "gateway", redirectUri }));
  const pages = (options.page ? [...entries, DEFAULT_SIGN_IN_PAGE] : [])
    .map((entry) => normalizeSignInPage(entry))
    .filter((page): page is string => page !== null && isRegistered(page))
    .slice(0, 1)
    .map((page): SignInReturnTo => ({ via: "page", page }));
  // A provider that takes one host name accepts `localhost` whatever it is.
  const takesLocalhost = entries.some((entry) => {
    const url = entry.includes("://") ? parseUrl(entry) : null;
    return url ? LOOPBACK.has(url.hostname) && !normalizeSignInPage(entry) : true;
  });
  const localhost: SignInReturnTo[] = takesLocalhost ? [{ via: "loopback" }] : [];

  const passed = new Set(words(passedOver));
  const inOrder = (ways: SignInReturnTo[]) => [
    ...ways.filter((way) => !passed.has(returnName(way))),
    ...ways.filter((way) => passed.has(returnName(way))),
  ];
  const ways =
    options.localhost === "caught"
      ? [...localhost, ...inOrder([...gateways, ...pages])]
      : options.localhost === "here"
        ? [...inOrder(gateways), ...localhost, ...pages]
        : [...inOrder([...gateways, ...pages]), ...localhost];

  const left = ways.filter((way) => !options.skip.includes(returnName(way)));
  const returnTo = left[0] ?? ways.at(-1) ?? { via: "loopback" };
  const names = ways.map(returnName);
  const listed = ways.map((way): ReturnWay => {
    const name = returnName(way);
    return {
      via: way.via,
      address: way.via === "loopback" ? localhostAddress : name,
      skip: names.filter((other) => other !== name),
      ...(name === returnName(returnTo) ? { current: true } : {}),
      ...(passed.has(name) ? { passedOver: true } : {}),
    };
  });
  return {
    returnTo,
    ...(left.length > 1 ? { otherWay: [...options.skip, returnName(returnTo)] } : {}),
    ...(listed.length > 1 ? { ways: listed } : {}),
  };
}

const words = (value: string): string[] => value.split(/[\s,]+/u).filter(Boolean);

/** Where a sign-in ends: what the host chose, or the provider's only way before there was a choice. */
export function signInEnd(session: {
  returnTo?: SignInReturnTo;
  publicBaseUrl?: string;
}): SignInReturnTo {
  if (session.returnTo) return session.returnTo;
  return session.publicBaseUrl
    ? { via: "gateway", redirectUri: gatewayReturnAddress(session.publicBaseUrl) }
    : { via: "loopback" };
}
