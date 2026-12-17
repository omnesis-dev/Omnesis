// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { publishGraph } from "../release/publish-graph.mjs";
import { assertPublishPolicy, normalizePublishAccess } from "../release/publish-policy.mjs";
import { releaseLineDistTag } from "../release/highest-version.mjs";

function isLoopback(url) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

export function publicationPolicy(
  { publish, registry, access, tag },
  version,
  archives,
  env = process.env,
) {
  const dryRun = !publish;
  const policy = { dryRun, registry, access: normalizePublishAccess(access), tag };
  if (dryRun) return policy;
  if (!registry || access !== "public" || !["latest", releaseLineDistTag(version)].includes(tag)) {
    throw new Error(
      "Publishing @omnesis/omnesis requires --registry URL --access public --tag latest|release-X.Y",
    );
  }
  const url = new URL(registry);
  const local = isLoopback(url);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.hostname.endsWith(".") ||
    !(url.protocol === "https:" || (url.protocol === "http:" && local))
  ) {
    throw new Error("Use an HTTPS registry or a loopback registry for tests");
  }
  if (!local && (env.OMNESIS_RELEASE_PUBLISH !== "1" || archives.length !== 4)) {
    throw new Error(
      "Remote npm publication requires OMNESIS_RELEASE_PUBLISH=1 and all four runtime archives",
    );
  }
  assertPublishPolicy({ ...policy, env });
  return policy;
}

// npm publishes a base64 JSON attachment; a full runtime can exceed even
// Node's maximum string size. Bind the launcher to the release bytes instead.
export async function buildNpm({ archives, output, version, values }) {
  // Only publish.mjs checks the digest of the launcher attached to the
  // release. Locally built archives may differ even at the same version.
  if (values.publish && values.registry && !isLoopback(new URL(values.registry))) {
    throw new Error(
      "Local builds can publish only to a loopback registry. Use the release workflow.",
    );
  }
  const policy = publicationPolicy(values, version, archives);
  const { engines } = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );
  const pkg = {
    name: "@omnesis/omnesis",
    version,
    engines,
    license: "AGPL-3.0-or-later",
    repository: { type: "git", url: "git+https://github.com/omnesis-dev/Omnesis.git" },
    bin: { omnesis: "bin/omnesis.cjs" },
    files: ["bin/omnesis.cjs"],
    archives: Object.fromEntries(
      archives.map(({ platform, architecture, bytes, sha256 }) => [
        `${platform}-${architecture}`,
        { bytes, sha256 },
      ]),
    ),
  };
  const stagingBase = join(output, ".stage");
  await publishGraph({
    ...policy,
    packages: [{ pkg }],
    stagingBase,
    tarballDir: output,
    stage() {
      mkdirSync(join(stagingBase, "bin"), { recursive: true });
      writeFileSync(join(stagingBase, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
      copyFileSync(new URL("../../LICENSE", import.meta.url), join(stagingBase, "LICENSE"));
      const launcher = join(stagingBase, pkg.bin.omnesis);
      copyFileSync(new URL("./npm-launcher.cjs", import.meta.url), launcher);
      chmodSync(launcher, 0o755);
      return stagingBase;
    },
  });
  rmSync(stagingBase, { recursive: true });
}
