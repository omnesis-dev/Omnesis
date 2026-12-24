// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  assertProcessCleanupConfirmed,
  hasUnconfirmedProcessCleanup,
  processLauncher,
} from "../process-launcher/index.js";
import { Refused, type ReadPublic } from "./public.js";

// The official yt-dlp stable release at the minimum accepted signature date.
// Its signer and key file are pinned here, never trusted from the update feed.
export const baseline = "2026.12.12";
const signedAt = 1797120954;
const keyDigest = "45d6b415928b5f3e228b461fa9e6d7eb56a824931c785ece00279a06c7a6d6e5";
const signer = "AC0CBBE6848D6A873464AF4E57CF65933B5A7581";
const version = z.string().regex(/^\d{4}\.\d{2}\.\d{2}(?:\.\d{1,3})?$/);
const signedManifest = z.object({
  version,
  key: z.string(),
  sums: z.string(),
  signature: z.string(),
});
type Receipt = z.infer<typeof signedManifest>;
const nextCheck = new Map<string, number>();
const day = 24 * 60 * 60_000;

export async function releaseAsset(
  name: string,
  tag: string,
  limit: number,
  signal: AbortSignal,
  read: ReadPublic,
): Promise<Buffer> {
  const source = new URL(
    "https://github.com/yt-dlp/yt-dlp/releases/download/" + version.parse(tag) + "/" + name,
  );
  return (
    await read(source, {
      signal,
      limit: () => limit,
      check: (url) => {
        if (url.href !== source.href && url.hostname !== "release-assets.githubusercontent.com")
          throw new Refused();
      },
    })
  ).body;
}

async function exact(href: string, signal: AbortSignal, read: ReadPublic): Promise<Buffer> {
  return (
    await read(new URL(href), {
      signal,
      limit: () => 512 * 1024,
      check: (url) => {
        if (url.href !== href) throw new Refused();
      },
    })
  ).body;
}

/** gpgv verifies only the keyring we provide. Require a successful, strong,
 * detached signature and a digest entry for the exact native asset. */
export function signedDigest(status: string, sums: string, name: string, tag: string) {
  const fields = status
    .split("\n")
    .find((line) => line.startsWith("[GNUPG:] VALIDSIG "))
    ?.split(" ");
  const timestamp = Number(fields?.[4]);
  const published = Date.parse(tag.slice(0, 10).replaceAll(".", "-") + "T00:00:00Z");
  const hashes = sums
    .trim()
    .split("\n")
    .filter((line) => line.slice(64) === "  " + name);
  const digest = hashes[0]?.slice(0, 64);
  if (
    !fields ||
    fields[2] !== signer ||
    !["8", "9", "10"].includes(fields[9]!) ||
    !Number.isSafeInteger(timestamp) ||
    timestamp <= signedAt ||
    timestamp * 1000 > Date.now() + day ||
    !Number.isFinite(published) ||
    Math.abs(timestamp * 1000 - published) > 3 * day ||
    hashes.length !== 1 ||
    !digest ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    throw new Error("Untrusted helper update");
  return { digest, timestamp };
}

async function verify(
  gpgv: string,
  dir: string,
  asset: string,
  receipt: Receipt,
  signal: AbortSignal,
) {
  if (createHash("sha256").update(receipt.key).digest("hex") !== keyDigest)
    throw new Error("Invalid signing key");
  const scratch = await mkdtemp(join(dir, "check-"));
  try {
    const key = Buffer.from(
      receipt.key
        .split("\n")
        .filter((line) => line && !line.startsWith("-") && !line.startsWith("="))
        .join(""),
      "base64",
    );
    const keyring = join(scratch, "trusted.gpg"),
      manifest = join(scratch, "sums"),
      signature = join(scratch, "sums.sig");
    await writeFile(keyring, key);
    await writeFile(manifest, receipt.sums);
    await writeFile(signature, Buffer.from(receipt.signature, "base64"));
    const result = await processLauncher().run(
      gpgv,
      ["--homedir", scratch, "--status-fd", "1", "--keyring", keyring, signature, manifest],
      { signal, cleanEnv: true, timeoutMs: 4000 },
    );
    assertProcessCleanupConfirmed(result);
    if (result.failure || result.exitCode !== 0) throw new Error("Invalid helper signature");
    return signedDigest(
      Buffer.from(result.stdout).toString(),
      receipt.sums,
      asset,
      receipt.version,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Refresh only when a user actually enriches a media link. Missing gpgv
 * always leaves the pinned baseline available. Never trust a cached digest
 * without re-verifying its signed receipt. The share queue runs serially. */
export async function useSignedRelease(
  dir: string,
  asset: string,
  signal: AbortSignal,
  read: ReadPublic,
  install: (tag: string, digest: string) => Promise<string>,
): Promise<string | undefined> {
  const gpgv = ["/usr/bin/gpgv", "/opt/homebrew/bin/gpgv", "/usr/local/bin/gpgv"].find(existsSync);
  if (!gpgv) return;
  const path = join(dir, "release.json");
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  let available: Receipt | undefined;
  let previousTime = signedAt;
  let previous: string | undefined;
  if (existing) {
    if (!existing.isFile() || existing.size > 200_000) throw new Error("Unsafe helper receipt");
    available = signedManifest.parse(JSON.parse(await readFile(path, "utf8")));
    const { timestamp, digest } = await verify(gpgv, dir, asset, available, signal);
    previousTime = timestamp;
    previous = await install(available.version, digest);
  }
  if ((nextCheck.get(dir) ?? 0) > Date.now()) return previous;
  nextCheck.set(dir, Date.now() + day);
  try {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    const latest = await exact(
      "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest",
      timeout,
      read,
    );
    const tag = z.object({ tag_name: version }).parse(JSON.parse(latest.toString())).tag_name;
    if (tag <= baseline || tag === available?.version) return previous;
    const receipt = {
      version: tag,
      key:
        available?.key ??
        (
          await exact(
            "https://raw.githubusercontent.com/yt-dlp/yt-dlp/master/public.key",
            timeout,
            read,
          )
        ).toString(),
      sums: (await releaseAsset("SHA2-256SUMS", tag, 64 * 1024, timeout, read)).toString(),
      signature: (await releaseAsset("SHA2-256SUMS.sig", tag, 4096, timeout, read)).toString(
        "base64",
      ),
    };
    const { timestamp, digest } = await verify(gpgv, dir, asset, receipt, signal);
    if (timestamp <= previousTime) return previous;
    const binary = await install(tag, digest);
    const temporary = join(dir, randomUUID());
    try {
      await writeFile(temporary, JSON.stringify(receipt), { flag: "wx", mode: 0o600, signal });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
    if (previous && previous !== binary) await rm(previous, { force: true }).catch(() => {});
    return binary;
  } catch (error) {
    signal.throwIfAborted();
    if (hasUnconfirmedProcessCleanup(error)) throw error;
    return previous;
  }
}
