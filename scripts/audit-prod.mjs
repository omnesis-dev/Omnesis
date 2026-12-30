// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Production dependency audit gate (run as `npm run audit:prod`).
 *
 * `npm audit` has no native allowlist, so this wraps it: it fails CI on any
 * moderate-or-higher advisory in the production dependency tree EXCEPT the ones
 * explicitly reviewed and accepted below. Prefer fixing (a version bump or a
 * package.json `overrides` entry) over allowlisting; only add an entry when the
 * advisory genuinely does not apply to how Omnesis ships, and say why.
 */

import { execFileSync } from "node:child_process";

/**
 * node-tar advisories whose only fix is tar 8, which cmake-js cannot use.
 */
const NODE_TAR_8_ONLY = [
  "GHSA-wpwg-r92p-fjjh",
  "GHSA-rgjp-p5j7-w36x",
  "GHSA-qv2w-fc3h-pm27",
  "GHSA-p96f-8xj2-g85p",
  "GHSA-mpg7-vg3p-wc3m",
  "GHSA-ffhw-4r4q-5cwv",
  "GHSA-7c32-79xj-j3jp",
  "GHSA-72fp-85cc-g945",
  "GHSA-mhqm-9wj8-w7r4",
  "GHSA-jmj2-9c5q-vw73",
  "GHSA-hqgx-p3r3-2cfg",
  "GHSA-gvrf-jx37-rjv5",
  "GHSA-6wwr-g865-f46r",
  "GHSA-4pf9-5fpx-xmr6",
  "GHSA-3wwj-8j6r-q339",
  "GHSA-98v3-7xjr-fg83",
  "GHSA-xm6h-2993-3ch9",
  "GHSA-9hmx-4f52-v64x",
  // Quadratic path reservation for deep or long linkpaths happens only while
  // async extract() unpacks an archive, which the path below never starts.
  "GHSA-5qxq-cgm8-6j7r",
  "GHSA-343g-5v7x-x325",
  // Allocation before decompression checks and buffering after EOF require
  // archive parsing; the Node-API-only path documented below never starts it.
  "GHSA-9239-v992-p74f",
  // Quadratic splitPrefix() runs only when Header.encode() writes an entry,
  // that is when create() or delete() packs or re-packs an archive. cmake-js
  // calls only tar.extract() and never creates or rewrites an archive.
  "GHSA-5vw7-xqq4-x9hg",
  // How the parser frames and names entries of a hostile archive, which only
  // reading one reaches: list(), extract() or a Parser.
  "GHSA-5mp5-f8vr-fwgg",
  "GHSA-qm2x-gh7j-rqqf",
  "GHSA-8282-h5g3-523j",
  "GHSA-844h-fxvq-x544",
  "GHSA-p4w4-63wp-74wq",
  // Quadratic stripping of repeated drive roots runs only on the path of an
  // entry being extracted.
  "GHSA-fv35-hr65-fh5c",
];
const NODE_TAR_8_ONLY_REASON =
  "node-tar mis-handles a hostile archive (symlink and linkpath escapes, PAX " +
  "header differentials, resource exhaustion), and only tar 8 fixes it. No " +
  "production path lists, extracts, creates or rewrites an archive with the root tar " +
  "copy. Omnesis never " +
  "imports tar; its one production importer is cmake-js under " +
  "node-llama-cpp, whose downloadTgz extracts Node or Electron headers from " +
  "nodejs.org or the Electron mirror (or the NVM_NODEJS_ORG_MIRROR / " +
  "ELECTRON_MIRROR the operator sets) only for a project that is not " +
  "Node-API. node-llama-cpp builds llama.cpp from source with cmake-js in its " +
  "llama/ directory, whose package.json declares binary.napi_versions, so " +
  "cmake-js skips the header download and never calls tar.extract(), the " +
  "only tar function cmake-js uses. " +
  "node-llama-cpp fetches CMake through `npm exec xpm`, outside this tree. " +
  "tar 8 replaces the stream API cmake-js pipes into (extract() returns a " +
  "promise), so overriding to it would break source builds. The root " +
  "override pins the newest 7.x. Revisit when cmake-js supports tar 8, or " +
  "if a production path starts extracting or writing an archive with it.";

/**
 * Reviewed, accepted advisories keyed by GHSA id. Keep this list SHORT and each
 * entry justified — an unjustified allowlist is worse than a red build.
 */
const ALLOWLIST = {
  "GHSA-hp3w-g68c-fv3c":
    "sprintf-js has no patched release. The production dependency is Mammoth's " +
    "argparse 1 CLI help formatter; Mammoth's conversion library never imports " +
    "argparse or sprintf-js. Omnesis calls convertToHtml/extractRawText and never " +
    "runs the Mammoth CLI or supplies printf format strings. The Office " +
    "extraction regression denies both modules in a fresh subprocess while " +
    "extracting document text containing hostile precision specifiers. The " +
    "read-yaml-file/js-yaml 3 path is development-only and likewise uses " +
    "argparse only in its separate CLI. Revisit if these CLI paths or " +
    "user-controlled format strings become part of the product.",
  "GHSA-frvp-7c67-39w9":
    "@hono/node-server serve-static path traversal is Windows-only (an encoded " +
    "backslash, %5C, is only a path separator on Windows). Omnesis's gateway " +
    "runs on Linux/macOS only. The fix is @hono/node-server 2.x, which violates " +
    "@hono/node-ws@1.x's peer dependency (^1.19.11) and would break the gateway " +
    "WebSocket stack. Revisit when @hono/node-ws supports node-server 2.x.",
  "GHSA-rmxm-3fg6-px4f":
    "@hono/node-server serveStatic decodes the request path twice. Omnesis never " +
    "calls serveStatic, and its own packages depend on 2.1.5, which has the fix. " +
    "The 1.19.x copy is there only for @hono/node-ws@1.x's peer dependency " +
    "(^1.19.11) and the MCP SDK's request adapter, neither of which serves " +
    "static files, and 1.x has no patched release. Revisit when " +
    "@hono/node-ws supports node-server 2.x.",
  "GHSA-25mm-r35j-6hgm":
    "node-tar's UnpackSync stops completing after a failing entry, and only " +
    "synchronous extraction reaches it. Nothing in production extracts " +
    "synchronously through the root tar copy: Omnesis never imports tar, and " +
    "cmake-js (under node-llama-cpp) only ever extracts asynchronously, piping " +
    "a gunzip stream into tar.extract(), and does not reach even that for " +
    "node-llama-cpp (see the tar-8-only entries). OpenClaw lists tar as a " +
    "dependency but bundles its own copy into its dist, which an override cannot reach; Omnesis imports only " +
    "its plugin SDK. The only fix is tar 8.0.0, a new API without Node " +
    "streams whose extract() returns a promise, so overriding to it would " +
    "break cmake-js's downloadTgz. Revisit when cmake-js supports tar 8 or " +
    "a patched 7.x is released.",
  "GHSA-fc5q-39xc-vjpf":
    "picomatch has no patched release; every version through 4.0.7 compiles a " +
    "repeated single-branch extglob such as +(*a) into an exponentially " +
    "backtracking expression. The production copies are the Local Files, " +
    "Obsidian and Maildir providers' own dependency, which compile only the " +
    "operator's exclude patterns, and every one of those calls passes " +
    "noextglob, so extglob groups are literal text and never reach that parser " +
    "path. Each provider's tests sync a folder past a hostile extglob pattern. " +
    "Revisit when picomatch ships a fix or a new production caller appears.",
  ...Object.fromEntries(NODE_TAR_8_ONLY.map((ghsa) => [ghsa, NODE_TAR_8_ONLY_REASON])),
};

const SEV_FAIL = new Set(["moderate", "high", "critical"]);

let raw;
try {
  raw = execFileSync("npm", ["audit", "--omit=dev", "--audit-level=moderate", "--json"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (err) {
  // npm audit exits non-zero when advisories exist; the JSON report is still on stdout.
  raw = (err.stdout ?? "").toString();
  if (!raw) {
    console.error("npm audit produced no output:", err.message);
    process.exit(2);
  }
}

const report = JSON.parse(raw);
const seen = new Map(); // ghsa -> { pkg, severity, title }
for (const [pkg, v] of Object.entries(report.vulnerabilities ?? {})) {
  for (const via of v.via ?? []) {
    if (typeof via !== "object") continue;
    const ghsa = String(via.url ?? "")
      .split("/")
      .pop();
    if (!ghsa || !SEV_FAIL.has(via.severity)) continue;
    if (!seen.has(ghsa)) seen.set(ghsa, { pkg, severity: via.severity, title: via.title ?? "" });
  }
}

const accepted = [];
const unaccepted = [];
for (const [ghsa, info] of seen) (ALLOWLIST[ghsa] ? accepted : unaccepted).push({ ghsa, ...info });

for (const a of accepted) {
  console.log(`ACCEPTED ${a.ghsa} — ${a.pkg} (${a.severity}): ${ALLOWLIST[a.ghsa]}`);
}
if (unaccepted.length > 0) {
  console.error(`\n${unaccepted.length} unaccepted production advisory/ies (moderate+):`);
  for (const a of unaccepted) console.error(`  - ${a.ghsa}  ${a.pkg} (${a.severity}): ${a.title}`);
  console.error(
    "\nFix it (version bump or a package.json `overrides` entry). Only if the " +
      "advisory genuinely does not apply to how Omnesis ships, add it to the " +
      "ALLOWLIST in scripts/audit-prod.mjs with a reason.",
  );
  process.exit(1);
}
console.log(`\nProduction audit clean (${accepted.length} reviewed+accepted advisory/ies).`);
