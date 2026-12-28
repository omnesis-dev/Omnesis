// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hostIsOwned } from "@omnesis/core/url-normalize";

/**
 * The capture policy of the Web Pages source — the contract between the
 * gateway, which owns it, and every paired browser, which enforces it.
 *
 * Capture settings are stored once, on the gateway, so a domain excluded in one
 * browser is excluded in all of them, a pause pauses every browser, and a page
 * the user deleted "for good" is never captured again anywhere. Browsers read
 * the policy over HTTP with their `write:web` token, cache it, and refuse to
 * capture until they hold one. This module is dependency-free apart from core's
 * browser-safe URL helpers, so it bundles into the extension's service worker
 * unchanged.
 */

/** A shared capture pause. `until: null` pauses until someone resumes. */
export interface WebCapturePause {
  until: number | null;
}

/** Built-in privacy rules every browser applies on top of the exclusion list. */
export interface WebCaptureRules {
  /**
   * Skip a page whose DOM carries a sensitive field: a password, a one-time
   * code or a payment card field, in the document or in an open shadow root.
   * Sign-in, verification, checkout and account pages carry them.
   */
  skipPasswordForms: boolean;
  /** Skip a page whose URL path contains one of these segments (case-insensitive, whole segment). */
  skipPathSegments: string[];
}

/**
 * The shared page-screenshot setting. When enabled, a browser saves a
 * screenshot of the visible part of each page it captures as that page's
 * preview. Off unless someone turns it on.
 */
export interface WebCaptureScreenshots {
  enabled: boolean;
  /**
   * `false` when the gateway cannot keep screenshots at all (its preview store
   * is unavailable); `enabled` then reads false whatever was chosen. Absent
   * otherwise.
   */
  available?: false;
}

/** The operator-editable half of the policy, as the gateway stores it. */
export interface WebCaptureSettings {
  pause: WebCapturePause | null;
  /** Bare lowercase hostnames; an entry also covers every subdomain. */
  excludedDomains: string[];
  screenshots: WebCaptureScreenshots;
}

/**
 * The wire shape of `GET /web-capture-policy`. `screenshots` is optional on
 * the type only because a browser may hold a policy from a gateway that
 * predates it; every current gateway sends it.
 */
export interface WebCapturePolicy extends Omit<WebCaptureSettings, "screenshots"> {
  screenshots?: WebCaptureScreenshots;
  /** ISO time the settings last changed; empty when they were never edited. */
  updatedAt: string;
  /** Hosts a dedicated source already covers; the gateway aggregates them from the collector. */
  ownedDomains: string[];
  rules: WebCaptureRules;
  /** External ids (SHA-256 of the normalized URL) of pages deleted with "never capture again". */
  removedPages: string[];
  /** True when `removedPages` was cut at the response cap; the gateway still refuses the rest on ingest. */
  removedPagesTruncated: boolean;
  /**
   * The gateway's own addresses a browser elsewhere can use, besides the one it
   * paired with. Present only in the answer to a browser that asked for them
   * with {@link GATEWAY_ADDRESSES_QUERY}. Read it through {@link gatewayAddressesOf}.
   */
  gatewayAddresses?: WebCaptureGatewayAddress[];
}

/** Added to `GET /web-capture-policy` by a browser that can use the gateway's other addresses. */
export const GATEWAY_ADDRESSES_QUERY = "addresses";

/** One HTTPS origin the gateway answers on, and the way a request takes to it. */
export interface WebCaptureGatewayAddress {
  /** `relay` goes through the Omnesis relay; `direct` is every other way. */
  via: "direct" | "relay";
  /** A canonical HTTPS origin on a public DNS name. */
  origin: string;
}

/** Upper bound on the addresses a browser takes from one policy. */
const MAX_GATEWAY_ADDRESSES = 8;

/**
 * The usable addresses of a policy: exact HTTPS origins on DNS names, each once.
 * Anything else in the field is left out on its own, so a malformed entry never
 * costs a browser its capture settings.
 */
export function gatewayAddressesOf(
  policy: Pick<WebCapturePolicy, "gatewayAddresses">,
): WebCaptureGatewayAddress[] {
  const listed: unknown = policy.gatewayAddresses;
  if (!Array.isArray(listed)) return [];
  const found = new Map<string, WebCaptureGatewayAddress>();
  for (const entry of listed as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { origin, via } = entry as { origin?: unknown; via?: unknown };
    if (typeof origin !== "string" || (via !== "direct" && via !== "relay")) continue;
    if (!isNamedHttpsOrigin(origin) || found.has(origin)) continue;
    found.set(origin, { origin, via });
    if (found.size === MAX_GATEWAY_ADDRESSES) break;
  }
  return [...found.values()];
}

/** A canonical HTTPS origin whose host is a DNS name with a dot, never an IP address or `localhost`. */
function isNamedHttpsOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    const host = url.hostname;
    return (
      url.protocol === "https:" &&
      url.origin === origin &&
      /^[a-z0-9.-]+$/.test(host) &&
      host.includes(".") &&
      !/^[\d.]+$/.test(host) &&
      !host.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}

export const EMPTY_WEB_CAPTURE_SETTINGS: WebCaptureSettings = {
  pause: null,
  excludedDomains: [],
  screenshots: { enabled: false },
};

/**
 * Whether the policy asks browsers to save page screenshots. A policy from a
 * gateway that predates the setting carries no `screenshots` block and reads
 * as off.
 */
export function screenshotsEnabled(policy: Pick<WebCapturePolicy, "screenshots">): boolean {
  return policy.screenshots?.enabled === true && policy.screenshots.available !== false;
}

/**
 * Conservative defaults: path segments that name authentication, payment,
 * account-management and credential flows — sign-in, multi-factor, API keys
 * and access tokens — where the rendered page is a form about the user or
 * shows a secret, rather than content worth indexing. Every browser applies
 * these whatever list a gateway serves, so a gateway can add segments but
 * never remove one. A segment that is also an ordinary word
 * ({@link GENERIC_SKIP_SEGMENTS}) is applied only where an account page puts
 * it; see {@link pathIsSkippedByRules}.
 */
export const DEFAULT_WEB_CAPTURE_RULES: WebCaptureRules = {
  skipPasswordForms: true,
  skipPathSegments: [
    "login",
    "log-in",
    "log_in",
    "logout",
    "signin",
    "sign-in",
    "sign_in",
    "signup",
    "sign-up",
    "sign_up",
    "register",
    "password",
    "reset-password",
    "forgot-password",
    "oauth",
    "oauth2",
    "authorize",
    "authenticate",
    "sso",
    "saml",
    "mfa",
    "2fa",
    "two-factor",
    "security_credentials",
    "api-tokens",
    "access-tokens",
    "personal-access-tokens",
    "personal_access_tokens",
    "api-keys",
    "apikeys",
    "api_keys",
    "checkout",
    "payment",
    "payments",
    "billing",
  ],
};

/**
 * Segments that are ordinary words as well as account pages: an article on
 * passwords, a library's `secrets` module, a `checkout` blog post, a file
 * under `src/auth/`. They refuse a page as one of its first two segments
 * (`/checkout`, `/vault/secrets`) — except on a code host, where those two are
 * an owner and a repository — or anywhere below an account area
 * (`/settings/security/passwords`).
 */
const GENERIC_SKIP_SEGMENTS: ReadonlySet<string> = new Set([
  "auth",
  "password",
  "passwords",
  "secrets",
  "credentials",
  "payment",
  "payments",
  "payment-methods",
  "payment_methods",
  "billing",
  "checkout",
  "register",
]);

/**
 * Segments that name an account's own keys, tokens and security settings,
 * and an ordinary page just as often (`/shop/keys`, `/tokens/northcoin`).
 * They refuse a page only below an account area, or on an application host.
 */
const ACCOUNT_SKIP_SEGMENTS: ReadonlySet<string> = new Set([
  "keys",
  "token",
  "tokens",
  "security",
  "api",
  "access",
  "webhooks",
]);

/** Segments below which a generic word names the account's own page. */
const ACCOUNT_AREAS = new Set([
  "settings",
  "account",
  "accounts",
  "my-account",
  "console",
  "dashboard",
  "admin",
  "user",
  "user_settings",
  "profile",
  "preferences",
  "manage",
]);

/** Host labels of an application, where every page is the signed-in user's own. */
const ACCOUNT_HOST = /^(?:app|dashboard|console|admin|my|manage|account|accounts|portal)\./;

/** Segments after which `secrets` names a secret store rather than a word. */
const SECRET_STORE_PARENTS = new Set(["ui", "vault", "admin", "integrations", "settings"]);

/** Hosts whose first two segments are an owner and a repository. */
const CODE_HOST = /^(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|gitlab\.[a-z0-9.-]+)$/;

/** Segments that mark a code host's file view; `-` counts only before one of them (GitLab). */
const CODE_VIEW_SEGMENTS = new Set(["blob", "tree", "raw"]);

/** Segments and host labels that mark documentation, a wiki or a blog. */
const READING_SEGMENTS = new Set([
  "docs",
  "doc",
  "documentation",
  "wiki",
  "library",
  "reference",
  "guide",
  "guides",
  "manual",
  "blog",
  "articles",
  "help",
  "learn",
  "commands",
  "tutorial",
  "tutorials",
  "faq",
]);
const READING_HOST =
  /^(?:docs?|developers?|wiki|learn|help|support|blog)\.|(?:^|\.)wikipedia\.org$/;

/** Consecutive segments that name a sign-in page together. */
const SKIPPED_SEGMENT_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["session", "new"],
  ["sessions", "new"],
];

/**
 * Sites every browser skips whatever the policy says, even before any
 * collector has announced the domains its sources own: mail, messaging,
 * sign-in and password-manager sites, whose pages are private correspondence
 * or credentials. Each entry also covers its subdomains.
 */
export const BUILT_IN_SKIP_DOMAINS: readonly string[] = [
  "mail.google.com",
  "chat.google.com",
  "messages.google.com",
  "voice.google.com",
  "accounts.google.com",
  "outlook.live.com",
  "outlook.office.com",
  "outlook.office365.com",
  "login.live.com",
  "login.microsoftonline.com",
  "teams.microsoft.com",
  "mail.yahoo.com",
  "mail.proton.me",
  "account.proton.me",
  "pass.proton.me",
  "drive.proton.me",
  "calendar.proton.me",
  "mail.protonmail.com",
  "account.protonmail.com",
  "icloud.com",
  "app.fastmail.com",
  "outlook.cloud.microsoft",
  "teams.live.com",
  "app.slack.com",
  "web.whatsapp.com",
  "web.telegram.org",
  "messenger.com",
  "1password.com",
  "my.1password.eu",
  "bitwarden.com",
  "vault.bitwarden.eu",
  "lastpass.com",
  "dashlane.com",
  "keepersecurity.com",
  "chat.reddit.com",
];

/**
 * Sites whose private messages live under one path of an otherwise public
 * site: every browser skips that path, on the site and its subdomains. A
 * workspace's Slack pages and Discord's app are paths of sites whose help,
 * blog and developer pages stay readable.
 */
const BUILT_IN_SKIP_PAGES: ReadonlyArray<readonly [domain: string, pathPrefix: string]> = [
  ["slack.com", "/archives"],
  ["slack.com", "/messages"],
  ["slack.com", "/client"],
  ["discord.com", "/channels"],
  ["discord.com", "/app"],
  ["discordapp.com", "/channels"],
  ["discordapp.com", "/app"],
  ["fastmail.com", "/mail"],
  ["facebook.com", "/messages"],
  ["linkedin.com", "/messaging"],
  ["x.com", "/messages"],
  ["twitter.com", "/messages"],
  ["instagram.com", "/direct"],
  ["reddit.com", "/message"],
];

/** A link's keyword segment that is followed by a credential: `/reset/<token>`, `/verify-email/<token>`. */
const TOKEN_LINK_KEYWORD =
  /^(?:reset|verify|invite|magic|activate|confirm|accept|accept-invitation)(?:[-_](?:password|email|account|link|invite|invitation))?$/;

/**
 * Whether a segment looks like a credential rather than a name: at least 16
 * base64url or hex characters, of at least two classes (letters and digits,
 * or both cases), and no hyphenated words (`team-offsite-2026`,
 * `booking-reference-ABC123`).
 */
function segmentLooksLikeToken(segment: string): boolean {
  if (segment.length < 16 || !/^[A-Za-z0-9_\-=.~]+$/.test(segment)) return false;
  if (/[A-Za-z]{2,}[-_][A-Za-z0-9]{2,}/.test(segment) && /[A-Za-z]{3,}[-_]/.test(segment)) {
    return false;
  }
  const digits = /[0-9]/.test(segment);
  const letters = /[A-Za-z]/.test(segment);
  return (digits && letters) || (/[a-z]/.test(segment) && /[A-Z]/.test(segment));
}

/**
 * The segments of a path as the rules compare them: decoded, with matrix
 * parameters (`;jsessionid=…`) stripped and empty segments (`//`) dropped.
 * Case is kept so a token's shape can be judged; compare lowercased.
 */
function pathSegments(pathname: string): string[] {
  return pathname
    .split("/")
    .map((raw) => {
      let segment = raw;
      try {
        segment = decodeURIComponent(segment);
      } catch {
        // A malformed escape is compared literally.
      }
      return segment.split(";")[0]!;
    })
    .filter(Boolean);
}

/**
 * Whether `pathname` is one every browser skips on its shape alone, whatever
 * the policy: a Cloudflare Access sign-in or token exchange (`/cdn-cgi/access`),
 * or a link that carries its own credential (`/reset/<token>`).
 */
export function pathIsSecretLink(pathname: string): boolean {
  const segments = pathSegments(pathname);
  return segments.some((segment, index) => {
    const lower = segment.toLowerCase();
    if (lower === "cdn-cgi" && segments[index + 1]?.toLowerCase().split(".")[0] === "access") {
      return true;
    }
    const next = segments[index + 1];
    return TOKEN_LINK_KEYWORD.test(lower) && next !== undefined && segmentLooksLikeToken(next);
  });
}

/** A host as the rules compare it: lowercase, without the trailing dot of a fully qualified name. */
function comparableHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.+$/, "");
}

/** Upper bound on `removedPages` in one policy response. */
export const REMOVED_PAGES_RESPONSE_CAP = 5_000;

/** Longest hostname the policy accepts. */
export const MAX_CAPTURE_DOMAIN_CHARS = 253;

/**
 * Normalize a user-entered domain to a bare lowercase hostname. Accepts a pasted
 * URL (`https://www.example.com/x`), a bare host (`Example.com`), or a host with
 * a leading dot, and returns the hostname (`example.com` / `www.example.com`).
 * A single-label host (`intranet`, `localhost`) is not a public domain and is
 * refused. Returns `""` for input with no usable host so the caller can reject it.
 */
export function normalizeCaptureDomain(input: string): string {
  const trimmed = input.trim().toLowerCase().replace(/^\.+/, "");
  if (!trimmed) return "";
  let host: string;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`);
    host = url.hostname.toLowerCase().replace(/\.+$/, "");
  } catch {
    return "";
  }
  if (!host || host.length > MAX_CAPTURE_DOMAIN_CHARS) return "";
  if (/^\d+(?:\.\d+){3}$/.test(host)) {
    return host.split(".").every((octet) => Number(octet) <= 255) ? host : "";
  }
  const labels = host.split(".");
  return labels.length >= 2 &&
    labels.every(
      (label) =>
        label.length >= 1 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
    )
    ? host
    : "";
}

/** Whether a pause is in force at `now`; a lapsed deadline reads as resumed. */
export function pauseActive(pause: WebCapturePause | null, now: number): boolean {
  if (!pause) return false;
  return pause.until === null || pause.until > now;
}

/** Remaining pause time in ms for a timed pause, or `null` for an indefinite pause / when resumed. */
export function pauseRemainingMs(pause: WebCapturePause | null, now: number): number | null {
  if (!pause || pause.until === null || !pauseActive(pause, now)) return null;
  return Math.max(0, pause.until - now);
}

/** A segment's name and its stem before a file extension (`login.php` → `login`). */
function segmentNames(segment: string): string[] {
  const lower = segment.toLowerCase();
  const dot = lower.indexOf(".");
  return dot > 0 ? [lower, lower.slice(0, dot)] : [lower];
}

/**
 * Whether a path is refused by the segment rules, on a page at `host`: a
 * specific segment (`login`, `api-keys`, `mfa`) anywhere, a pair such as
 * `sessions/new`, `secrets` after a secret store's parent, and the words in
 * {@link GENERIC_SKIP_SEGMENTS} and {@link ACCOUNT_SKIP_SEGMENTS} where an
 * account page puts them. A documentation, wiki or blog page, or a file in a
 * repository, is exempt from every one of those words unless its path holds
 * an account area: a guide to API keys or multi-factor sign-in is reading.
 */
function pathIsSkippedByRules(
  host: string,
  pathname: string,
  segments: readonly string[],
): boolean {
  const comparable = comparableHost(host);
  const parts = pathSegments(pathname).map((segment) => segment.toLowerCase());
  const specific = new Set(
    segments
      .map((segment) => segment.toLowerCase())
      .filter((name) => !GENERIC_SKIP_SEGMENTS.has(name) && !ACCOUNT_SKIP_SEGMENTS.has(name)),
  );
  const codeHost = CODE_HOST.test(comparable);
  const accountHost = ACCOUNT_HOST.test(comparable);
  const codeView = parts.some(
    (part, index) =>
      CODE_VIEW_SEGMENTS.has(part) && (codeHost || parts[index - 1] === "-" || index >= 2),
  );
  // A file view's first two segments on a code host are its owner and
  // repository (`kubernetes/dashboard`), never an account area.
  const firstAccountArea = parts.findIndex(
    (part, index) => ACCOUNT_AREAS.has(part) && !(codeHost && codeView && index < 2),
  );
  const reading = READING_HOST.test(comparable) || parts.some((part) => READING_SEGMENTS.has(part));
  const exempt = firstAccountArea < 0 && (codeView || reading);
  return parts.some((part, index) => {
    if (index > 0 && SKIPPED_SEGMENT_PAIRS.some(([a, b]) => parts[index - 1] === a && part === b)) {
      return true;
    }
    if (part === "secrets" && index > 0 && SECRET_STORE_PARENTS.has(parts[index - 1]!)) return true;
    return segmentNames(part).some((name) => {
      if (specific.has(name)) return !exempt;
      const generic = GENERIC_SKIP_SEGMENTS.has(name);
      if (!generic && !ACCOUNT_SKIP_SEGMENTS.has(name)) return false;
      if (exempt) return false;
      const belowAccount = firstAccountArea >= 0 && firstAccountArea < index;
      if (belowAccount || accountHost) return true;
      return generic && index <= 1 && !codeHost;
    });
  });
}

/**
 * Whether a page's fragment anchor (`#personal-access-tokens`) or a query
 * value that picks a section of the page (`?section=security_credentials`,
 * `?tab=api-keys`) names a specific credential page. Only the specific
 * segments count here, and only under a key that names a section: any other
 * query, such as a search for `?q=sso`, names what a page is about.
 */
function extrasNameCredentialPage(url: URL, segments: readonly string[]): boolean {
  const specific = new Set(
    segments
      .map((segment) => segment.toLowerCase())
      .filter((name) => !GENERIC_SKIP_SEGMENTS.has(name) && !ACCOUNT_SKIP_SEGMENTS.has(name)),
  );
  const values: string[] = [];
  for (const target of judgedUrls(url)) {
    for (const [key, value] of target.searchParams) {
      if (SECTION_PARAMS.has(key.toLowerCase())) values.push(value);
    }
    if (target.hash && !/^#!?\//.test(target.hash)) values.push(target.hash.slice(1));
  }
  return values.some((value) => specific.has(value.trim().toLowerCase()));
}

/** Query keys whose value picks a section, tab or view of the page. */
const SECTION_PARAMS = new Set(["section", "tab", "page", "view", "panel", "pane", "screen"]);

/**
 * The addresses a page is judged by: its own, and for a single-page app that
 * routes in the fragment (`/#/settings/tokens`, `/#!/settings/tokens`), the
 * routed address too.
 */
function judgedUrls(url: URL): URL[] {
  const route = url.hash.startsWith("#/")
    ? url.hash.slice(1)
    : url.hash.startsWith("#!/")
      ? url.hash.slice(2)
      : null;
  if (route === null) return [url];
  try {
    return [url, new URL(route, url.origin)];
  } catch {
    return [url];
  }
}

/** The paths a page is judged by; see {@link judgedUrls}. */
function judgedPaths(url: URL): string[] {
  return judgedUrls(url).map((target) => target.pathname);
}

/** Whether a path falls under one of the built-in private message paths of `host`. */
function pageIsBuiltInSkip(host: string, paths: readonly string[]): boolean {
  return BUILT_IN_SKIP_PAGES.some(([domain, prefix]) => {
    if (!hostIsOwned(host, [domain])) return false;
    const wanted = pathSegments(prefix).map((segment) => segment.toLowerCase());
    return paths.some((path) => {
      const parts = pathSegments(path).map((segment) => segment.toLowerCase());
      return wanted.every((segment, index) => parts[index] === segment);
    });
  });
}

/** Whether the path, or a fragment-routed path, is one no browser captures. */
function pathIsSkipped(url: URL, host: string, policySegments: readonly string[]): boolean {
  const segments = [...DEFAULT_WEB_CAPTURE_RULES.skipPathSegments, ...policySegments];
  return (
    judgedPaths(url).some(
      (path) => pathIsSecretLink(path) || pathIsSkippedByRules(host, path, segments),
    ) || extrasNameCredentialPage(url, segments)
  );
}

export type CaptureRefusal =
  | "invalid-url"
  | "gateway-host"
  | "excluded-domain"
  | "owned-domain"
  | "built-in-domain"
  | "skipped-path"
  | "paused"
  | "removed-page";

export type CaptureVerdict = { allowed: true } | { allowed: false; reason: CaptureRefusal };

/**
 * Judge one page URL against the policy. The gateway's own host is refused so
 * a browser never indexes the Omnesis portal into the corpus, and so are the
 * other hosts it answers on, each exactly, and the
 * built-in mail, messaging and password-manager sites. A path that names a
 * sign-in, payment or credential flow, or carries a token of its own, is
 * refused whatever list the policy holds. `externalId` is
 * the page's content-plane id when the caller has computed it; without it the
 * removed-pages check is skipped.
 */
export function judgeCaptureUrl(
  policy: WebCapturePolicy,
  url: string,
  context: {
    gatewayHost: string;
    otherGatewayHosts?: readonly string[];
    now: number;
    externalId?: string;
  },
): CaptureVerdict {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { allowed: false, reason: "invalid-url" };
  }
  const host = comparableHost(parsed.hostname);
  if (hostIsOwned(host, [context.gatewayHost]) || context.otherGatewayHosts?.includes(host)) {
    return { allowed: false, reason: "gateway-host" };
  }
  if (hostIsOwned(host, policy.excludedDomains)) {
    return { allowed: false, reason: "excluded-domain" };
  }
  if (hostIsOwned(host, policy.ownedDomains)) return { allowed: false, reason: "owned-domain" };
  if (hostIsOwned(host, BUILT_IN_SKIP_DOMAINS) || pageIsBuiltInSkip(host, judgedPaths(parsed))) {
    return { allowed: false, reason: "built-in-domain" };
  }
  if (pathIsSkipped(parsed, host, policy.rules.skipPathSegments)) {
    return { allowed: false, reason: "skipped-path" };
  }
  if (pauseActive(policy.pause, context.now)) return { allowed: false, reason: "paused" };
  if (context.externalId !== undefined && policy.removedPages.includes(context.externalId)) {
    return { allowed: false, reason: "removed-page" };
  }
  return { allowed: true };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isScreenshots(value: unknown): value is WebCaptureScreenshots | undefined {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  const screenshots = value as { enabled?: unknown; available?: unknown };
  return (
    typeof screenshots.enabled === "boolean" &&
    (screenshots.available === undefined || screenshots.available === false)
  );
}

function isPause(value: unknown): value is WebCapturePause | null {
  if (value === null) return true;
  if (typeof value !== "object") return false;
  const until = (value as { until?: unknown }).until;
  return until === null || (typeof until === "number" && Number.isFinite(until));
}

export function isWebCaptureRules(value: unknown): value is WebCaptureRules {
  if (typeof value !== "object" || value === null) return false;
  const rules = value as Partial<WebCaptureRules>;
  return typeof rules.skipPasswordForms === "boolean" && isStringArray(rules.skipPathSegments);
}

/** Structural guard for a policy read off the wire or out of a cache. */
export function isWebCapturePolicy(value: unknown): value is WebCapturePolicy {
  if (typeof value !== "object" || value === null) return false;
  const policy = value as Partial<WebCapturePolicy>;
  return (
    typeof policy.updatedAt === "string" &&
    isPause(policy.pause) &&
    isStringArray(policy.excludedDomains) &&
    isStringArray(policy.ownedDomains) &&
    isWebCaptureRules(policy.rules) &&
    isStringArray(policy.removedPages) &&
    typeof policy.removedPagesTruncated === "boolean" &&
    isScreenshots(policy.screenshots)
  );
}
