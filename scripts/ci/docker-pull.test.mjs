// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { describe, expect, test } from "vitest";

const root = join(import.meta.dirname, "../..");
const read = (path) => readFileSync(join(root, path), "utf8");
const pull = "scripts/ci/docker-pull.sh";
const digest = "semgrep/semgrep@sha256:" + "a".repeat(64);
function run(images, mode = "ok") {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-docker-images-"));
  try {
    writeFileSync(join(dir, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(
      join(dir, "docker"),
      `#!/bin/sh
echo "$*" >> "$LOG"
case "$1" in
  tag) [ "$MODE" != tag-failed ] ;;
  pull)
    echo "docker progress"
    if [ "$MODE" = ok ]; then exit 0; fi
    case "$3" in
      mirror.gcr.io/*) [ "$MODE" != offline ] ;;
      *) echo "HTTP 429" >&2; exit 1 ;;
    esac
    ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o755 },
    );
    const log = join(dir, "calls");
    writeFileSync(log, "");
    const result = spawnSync("bash", [pull, ...images], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: dir + ":/usr/bin:/bin", MODE: mode, LOG: log },
    });
    return { ...result, calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// docker-pull.sh is a bash script that drives a fake POSIX `docker` on a
// colon-separated PATH. It runs only on the Linux and macOS runners that build
// and scan images, and Windows has neither the shebang stubs nor that PATH, so
// its behaviour has no Windows meaning. The workflow checks below stay portable.
describe.skipIf(process.platform === "win32")("scripts/ci/docker-pull.sh", () => {
  test("successful Hub pulls use the original images", () => {
    const { status, calls } = run(["--ci", "node:24-bookworm", "ubuntu:24.04", "debian:13"]);
    expect(status).toBe(0);
    expect(calls).toEqual([
      "pull --quiet node:24-bookworm",
      "pull --quiet ubuntu:24.04",
      "pull --quiet debian:13",
    ]);
  });
  test("the Docker daemon can use the cached image under the original Dockerfile tag", () => {
    const { status, calls } = run(["--ci", "node:24-bookworm"], "limited");
    expect(status).toBe(0);
    expect(calls).toEqual([
      "pull --quiet node:24-bookworm",
      "pull --quiet mirror.gcr.io/library/node:24-bookworm",
      "tag mirror.gcr.io/library/node:24-bookworm node:24-bookworm",
    ]);
    expect(run(["--ci", "node:24-slim"], "tag-failed").status).not.toBe(0);
  });
  test.each(["ok", "limited"])("scanner runs the selected immutable digest (%s)", (mode) => {
    const { status, calls, stdout } = run(["--ci", digest], mode);
    expect(status).toBe(0);
    const selected = mode === "ok" ? digest : "mirror.gcr.io/" + digest;
    expect(stdout).toBe(selected + "\n");
    expect(calls.at(-1)).toBe("pull --quiet " + selected);
  });
  test("both registries unavailable fails closed and release pulls still use Hub only", () => {
    const failed = run(["--ci", digest], "offline");
    expect(failed.status).not.toBe(0);
    expect(failed.calls).toHaveLength(6);
    expect(failed.stdout).toBe("");
    const release = run([digest], "limited");
    expect(release.status).not.toBe(0);
    expect(release.calls).toEqual(Array(3).fill("pull --quiet " + digest));
  });
  test.each(["ghcr.io/example/secret:latest", "private/image:1", "semgrep/semgrep:latest", "-q"])(
    "does not offer %s to a public cache",
    (image) => {
      const result = run(["--ci", image]);
      expect(result.status).not.toBe(0);
      expect(result.calls).toEqual([]);
    },
  );
});
const workflow = (name) => parse(read(".github/workflows/" + name + ".yml"));
test("each validation job preloads all external Dockerfile tags for the native builder", () => {
  const images = (file) =>
    new Set(
      [
        ...read(file).matchAll(/^(?:FROM (?:--platform=\S+ )?|COPY --from=)([\w.-]+:[\w.-]+)/gmu),
      ].map((m) => m[1]),
    );
  const expected = {
    docker: ["Dockerfile"],
    "docker-smoke": ["Dockerfile", "Dockerfile"],
    "docker-e2e": ["scripts/docker-e2e/Dockerfile", "scripts/docker-e2e/systemd/Dockerfile"],
    "topology-e2e": ["scripts/docker-topology/Dockerfile"],
    "install-e2e": ["Dockerfile"],
  };
  for (const [name, files] of Object.entries(expected)) {
    const all = workflow(name).jobs;
    const jobs = name === "install-e2e" ? [all["docker-host-linux"]] : Object.values(all);
    expect(jobs).toHaveLength(files.length);
    jobs.forEach(({ steps }, i) => {
      const preload = steps.findIndex((step) => step.run?.startsWith(pull + " --ci "));
      expect(preload, name).toBeGreaterThan(-1);
      const tags = images(files[i]);
      if (name === "docker-smoke" && i === 0) tags.add("registry:2");
      expect(new Set(steps[preload].run.trim().split(" ").slice(2))).toEqual(tags);
      expect(steps.some((step) => step.uses?.startsWith("docker/setup-buildx-action"))).toBe(false);
    });
  }
});
test.each(["security-static", "install-smoke"])(
  "%s uses the resolved digest with no implicit second pull",
  (name) => {
    const text = read(".github/workflows/" + name + ".yml");
    expect(text).toMatch(
      /image="\$\(scripts\/ci\/docker-pull\.sh --ci [\w/]+@sha256:[a-f0-9]{64}\)"/u,
    );
    expect(text).toContain("docker run --pull=never");
    expect(text).toContain('"$image"');
  },
);
