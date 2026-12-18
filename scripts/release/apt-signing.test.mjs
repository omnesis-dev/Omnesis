// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { promote, R2Store } from "../distribution/promote-apt.mjs";

const hasTools =
  process.platform === "linux" &&
  ["apt-ftparchive", "apt-get", "apt-cache", "curl", "dpkg-deb", "gpg", "gpgconf", "gpgv"].every(
    (cmd) => spawnSync(cmd, ["--version"]).status === 0,
  );
const { version } = JSON.parse(
  readFileSync(new URL("../../packages/cli/package.json", import.meta.url), "utf8"),
);
const arches = ["amd64", "arm64"];
const base = "https://packages.example.org/apt";

function signingCredentials(root, run) {
  const home = join(root, "issuer");
  mkdirSync(home, { mode: 0o700 });
  const passphrase = randomBytes(32).toString("hex");
  const gpg = (...args) =>
    run(
      "gpg",
      [
        "--homedir",
        home,
        "--batch",
        "--pinentry-mode",
        "loopback",
        "--passphrase-fd",
        "0",
        ...args,
      ],
      passphrase,
    );
  try {
    gpg("--quick-gen-key", "Test <signing@example.org>", "rsa3072", "sign", "1d");
    const fingerprint = gpg("--with-colons", "--list-keys")
      .split("\n")
      .find((line) => line.startsWith("fpr:"))
      .split(":")[9];
    return {
      APT_SIGNING_PRIVATE_KEY: gpg("--armor", "--export-secret-keys", fingerprint),
      APT_SIGNING_PASSPHRASE: passphrase,
      APT_FINGERPRINT: fingerprint,
    };
  } finally {
    // The signer has to import the secret and unlock it without a cached passphrase.
    run("gpgconf", ["--homedir", home, "--kill", "gpg-agent"]);
    rmSync(home, { recursive: true });
  }
}

function tinyDebs(root, run, release) {
  const input = join(root, "input-" + release);
  const pkg = join(root, "package-" + release);
  mkdirSync(input);
  mkdirSync(join(pkg, "DEBIAN"), { recursive: true });
  chmodSync(join(pkg, "DEBIAN"), 0o755);
  for (const arch of arches) {
    writeFileSync(
      join(pkg, "DEBIAN/control"),
      `Package: omnesis
Version: ${release}-1
Architecture: ${arch}
Maintainer: Fixture <test@example.org>
Description: Disposable signing fixture
`,
    );
    run("dpkg-deb", ["--build", "--root-owner-group", pkg, input]);
  }
  return input;
}

function checkClients(root, repo, run, env) {
  const key = join(repo, "omnesis-archive-keyring.gpg");
  const sources = join(root, "local.sources");
  const published = readFileSync(join(repo, "omnesis.sources"), "utf8");
  expect(published).toContain("URIs: " + base + "\n");
  const local = published
    .replace(base, pathToFileURL(repo).href)
    .replace("Signed-By: /etc/apt/keyrings/omnesis-archive-keyring.gpg", "Signed-By: " + key);
  expect(local).not.toMatch(/https?:/u);
  writeFileSync(sources, local);
  env.APT_CONFIG = join(root, "apt.conf");
  const lists = join(root, "lists");
  writeFileSync(
    env.APT_CONFIG,
    `Dir::Etc::parts "-"; Dir::Etc::main "-";
Dir::Etc::sourceparts "-"; Dir::Etc::sourcelist "${sources}";
Dir::State::lists "${lists}"; Dir::Cache "${root}";
Dir::State::status "/dev/null"; Acquire::Languages "none";
APT::Architectures { "amd64"; "arm64"; };
`,
  );
  const suite = join(repo, "dists/stable");
  // Force APT to use the content-addressed indexes, as a client with an
  // earlier InRelease would need to do across an in-flight promotion.
  for (const arch of arches) {
    const directory = join(suite, "main", "binary-" + arch);
    for (const name of ["Packages", "Packages.gz"]) {
      const file = join(directory, name);
      const bytes = readFileSync(file);
      for (const hash of ["SHA256", "SHA512"]) {
        const digest = createHash(hash).update(bytes).digest("hex");
        expect(readFileSync(join(directory, "by-hash", hash, digest)).equals(bytes)).toBe(true);
      }
      rmSync(file);
    }
  }
  const update = () => {
    rmSync(lists, { recursive: true, force: true });
    mkdirSync(join(lists, "partial"), { recursive: true });
    run("apt-get", ["update", "--error-on=any"]);
  };
  update();
  for (const arch of arches) {
    expect(run("apt-cache", ["policy", "omnesis:" + arch])).toContain(
      "Candidate: " + version + "-1",
    );
    run("apt-get", ["download", "omnesis:" + arch]);
    const name = `omnesis_${version}-1_${arch}.deb`;
    const expected = readFileSync(join(repo, "pool/main/o/omnesis", name));
    expect(readFileSync(join(root, name)).equals(expected)).toBe(true);
  }
  const signed = join(suite, "InRelease");
  const text = readFileSync(signed, "utf8");
  expect(text).toContain("Acquire-By-Hash: yes");
  expect(text).toContain("X-Omnesis-Version: " + version);
  writeFileSync(signed, text.replace("Origin: Omnesis", "Origin: Tampered"));
  expect(update).toThrow();
}

test.skipIf(!hasTools)(
  "APT signing and R2 promotion protect credentials and keep both architectures installable across a failed upgrade",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "apt-test-"));
    const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root, LC_ALL: "C" };
    const options = { env, encoding: "utf8", stdio: "pipe", timeout: 20000 };
    const run = (cmd, args, input) => execFileSync(cmd, args, { ...options, input, cwd: root });
    try {
      const input = tinyDebs(root, run, version);
      const credentials = signingCredentials(root, run);
      const sign = (dir, overrides, release = version, packages = input) => {
        const output = join(root, dir);
        const secrets = { ...credentials, ...overrides };
        const result = spawnSync(
          process.execPath,
          ["scripts/distribution/sign-apt.mjs", packages, output],
          {
            ...options,
            env: { ...env, ...secrets, APT_BASE_URL: base, RELEASE_TAG: "v" + release },
          },
        );
        expect(result.error).toBeUndefined();
        const log = result.stdout + result.stderr;
        const privateData = secrets.APT_SIGNING_PRIVATE_KEY.split("\n").find(
          (line) => line.length >= 60,
        );
        for (const value of ["PRIVATE KEY BLOCK", privateData, secrets.APT_SIGNING_PASSPHRASE]) {
          expect(log.includes(value)).toBe(false);
        }
        expect(
          readdirSync(root).filter((name) => /^(?:apt-key-|\.apt-snapshot-)/u.test(name)),
        ).toEqual([]);
        if (overrides) {
          expect(result.status).toBeGreaterThan(0);
          expect(readdirSync(output)).toEqual([]);
        } else {
          expect(result.status, log).toBe(0);
        }
        return output;
      };
      sign("mismatch", { APT_FINGERPRINT: "A".repeat(40) });
      sign("locked", { APT_SIGNING_PASSPHRASE: randomBytes(32).toString("hex") });
      const repo = sign("published");
      const suite = join(repo, "dists/stable");
      const verify = (...files) =>
        run("gpgv", [
          "--status-fd",
          "1",
          "--keyring",
          join(repo, "omnesis-archive-keyring.gpg"),
          ...files.map((file) => join(suite, file)),
        ]);
      expect(verify("Release.gpg", "Release")).toContain("VALIDSIG " + credentials.APT_FINGERPRINT);
      expect(verify("InRelease")).toContain("VALIDSIG " + credentials.APT_FINGERPRINT);
      const next = version.split(".");
      next[2] = String(Number(next[2]) + 1);
      const newer = next.join(".");
      const second = sign("next", undefined, newer, tinyDebs(root, run, newer));
      await checkPromotion(repo, second, newer, (bucket) => {
        // Model an interrupted promotion by giving a clean APT client exactly
        // the mixture of old and new objects the remote service would serve.
        const mixed = join(root, "interrupted");
        for (const [key, bytes] of bucket) {
          const file = join(mixed, key);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, bytes);
        }
        checkClients(root, mixed, run, env);
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
);

const prefix = "/omnesis-packages/apt/";
const pointer = "dists/stable/InRelease";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const etag = (bytes) => '"' + digest(bytes).slice(0, 32) + '"';

// Rebuild the request as received over HTTP, including the bucket path and host.
function authorized({ headers, url, method }, body) {
  const auth =
    /^AWS4-HMAC-SHA256 Credential=example-id\/(\d{8}\/auto\/s3\/aws4_request),\s*SignedHeaders=([^,]+),\s*Signature=([0-9a-f]{64})$/u.exec(
      headers.authorization,
    );
  if (!auth) return false;
  const [, scope, names, signature] = auth;
  const timestamp = headers["x-amz-date"];
  const sha = digest(body);
  if (headers["x-amz-content-sha256"] !== sha || !scope.startsWith(timestamp.slice(0, 8)))
    return false;
  const canonical = names
    .split(";")
    .map((name) => name + ":" + headers[name] + "\n")
    .join("");
  const request = [method, url, "", canonical, names, sha].join("\n");
  const message = ["AWS4-HMAC-SHA256", timestamp, scope, digest(request)].join("\n");
  const signingKey = scope
    .split("/")
    .reduce((key, part) => createHmac("sha256", key).update(part).digest(), "AWS4example-secret");
  return createHmac("sha256", signingKey).update(message).digest("hex") === signature;
}

async function checkPromotion(repo, second, newer, inspectInterrupted) {
  const bucket = new Map();
  const writes = [];
  let failAt;
  let corrupt;
  let race;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (!req.url.startsWith(prefix) || !authorized(req, body)) return res.writeHead(403).end();
    const key = req.url.slice(prefix.length);
    if (req.method === "GET") {
      const data = bucket.get(key);
      if (!data) return res.writeHead(404).end();
      if (key === corrupt) return res.writeHead(200, { ETag: etag(data) }).end("damaged");
      return res.writeHead(200, { ETag: etag(data) }).end(data);
    }
    if (req.method !== "PUT") return res.writeHead(405).end();
    if (key === failAt) return res.writeHead(503).end();
    if (key === pointer && race) bucket.set(key, race);
    if (
      (req.headers["if-none-match"] === "*" && bucket.has(key)) ||
      (req.headers["if-match"] &&
        (!bucket.has(key) || req.headers["if-match"] !== etag(bucket.get(key))))
    ) {
      return res.writeHead(412).end();
    }
    writes.push(key);
    bucket.set(key, body);
    return res.writeHead(200, { ETag: etag(body) }).end();
  });
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  try {
    const store = new R2Store(
      "http://127.0.0.1:" + server.address().port + prefix.slice(0, -1),
      "example-id",
      "example-secret",
    );
    const old = () => promote(repo, "v" + version, store);
    const upgrade = () => promote(second, "v" + newer, store);
    const previous = readFileSync(join(repo, pointer));
    const latest = readFileSync(join(second, pointer));
    const deb = "pool/main/o/omnesis/omnesis_" + version + "-1_amd64.deb";

    // A changed package between the signing and upload steps must fail locally.
    const local = join(repo, deb);
    const original = readFileSync(local);
    writeFileSync(local, "altered package");
    await expect(old()).rejects.toThrow(/signed index/u);
    expect(writes).toHaveLength(0);
    writeFileSync(local, original);

    // Immutable object conflicts must never overwrite an existing package.
    const conflict = Buffer.from("different object");
    bucket.set(deb, conflict);
    await expect(old()).rejects.toThrow(/Immutable/u);
    expect(bucket.get(deb)).toEqual(conflict);
    expect(bucket.has(pointer)).toBe(false);
    bucket.delete(deb);
    corrupt = deb;
    await expect(old()).rejects.toThrow(/readback/u);
    expect(bucket.has(pointer)).toBe(false);
    corrupt = undefined;
    failAt = pointer;
    await expect(old()).rejects.toThrow(/503/u);
    for (const name of ["Release", "Release.gpg", "InRelease"])
      expect(bucket.has("dists/stable/" + name)).toBe(false);
    failAt = undefined;
    await old();
    expect(bucket.get(pointer)).toEqual(previous);
    expect(writes.at(-1)).toBe(pointer);
    await old();
    expect(bucket.get(pointer)).toEqual(previous);

    // Break the final write. Old clients must still find the prior hashed indexes.
    failAt = pointer;
    await expect(upgrade()).rejects.toThrow(/503/u);
    expect(bucket.get(pointer)).toEqual(previous);
    for (const [key, data] of bucket) {
      if (key.includes("/by-hash/"))
        expect(createHash(key.split("/").at(-2)).update(data).digest("hex")).toBe(
          key.split("/").at(-1),
        );
    }
    inspectInterrupted(bucket);
    failAt = undefined;
    race = Buffer.from("concurrent writer");
    await expect(upgrade()).rejects.toThrow(/412/u);
    expect(bucket.get(pointer)).toEqual(race);
    race = undefined;
    await expect(upgrade()).rejects.toThrow();
    bucket.set(pointer, previous);
    await upgrade();
    expect(bucket.get(pointer)).toEqual(latest);
    expect(bucket.get(deb)).toEqual(readFileSync(join(repo, deb)));
    const before = writes.length;
    await expect(old()).rejects.toThrow(/downgrade/u);
    expect(bucket.get(pointer)).toEqual(latest);
    expect(writes).toHaveLength(before);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
