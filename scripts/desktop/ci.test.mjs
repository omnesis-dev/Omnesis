// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { expect, test } from "vitest";
import { desktopRuntimeHost } from "../../packages/cli/src/test-fixtures/desktop-platform.ts";

const workflow = parse(
  await readFile(new URL("../../.github/workflows/macos-desktop.yml", import.meta.url), "utf8"),
);
const validation = parse(
  await readFile(new URL("../../.github/workflows/full-validation.yml", import.meta.url), "utf8"),
);
const job = workflow.jobs["native-desktop"];
const matrix = [
  { arch: "arm64", os: "macos-26", ui_tests: true, system_icons: true },
  { arch: "x64", os: "macos-26-intel", ui_tests: false, system_icons: false },
];

/**
 * The matrix a job's `include` expression yields for one `include_x64` input. The workflow
 * writes it as `fromJSON(format('[{0}{1}]', '<arm64>', inputs.include_x64 && ',<x64>' || ''))`;
 * anything else fails here.
 */
function matrixFor(include, includeX64) {
  const shape =
    /^\$\{\{ fromJSON\(format\('\[\{0\}\{1\}\]', '([^']+)', inputs\.include_x64 && '([^']+)' \|\| ''\)\) \}\}$/u;
  const [, arm64, x64] = shape.exec(include.replace(/\s+/gu, " ").trim()) ?? [];
  expect(arm64, `unexpected matrix expression: ${include}`).toBeDefined();
  return JSON.parse(`[${arm64}${includeX64 ? x64 : ""}]`);
}

test("the x64 macOS jobs run only when full validation asks for them", () => {
  expect(workflow.on.workflow_call.inputs.include_x64).toEqual({ type: "boolean", required: true });
  expect(workflow.on.workflow_dispatch.inputs.include_x64).toMatchObject({
    type: "boolean",
    default: true,
  });
  expect(validation.jobs.desktop.with.include_x64).toBe(
    "${{ needs.scope.outputs.desktop_x64 == 'true' }}",
  );
  expect(validation.jobs.scope.outputs.desktop_x64).toBe("${{ steps.scope.outputs.desktop_x64 }}");
  // The desktop lane is one verdict entry, so a failed x64 job fails a sweep's verdict.
  expect(validation.jobs.verdict.needs).toContain("desktop");
  for (const name of ["native-desktop", "external-ax-control"]) {
    const include = workflow.jobs[name].strategy.matrix.include;
    expect(matrixFor(include, false).map(({ arch }) => arch)).toEqual(["arm64"]);
    expect(matrixFor(include, true).map(({ arch, os }) => `${arch}:${os}`)).toEqual([
      "arm64:macos-26",
      "x64:macos-26-intel",
    ]);
  }
});

test("desktop CI runs the full native job independently on ARM and Intel", () => {
  expect(job.strategy["fail-fast"]).toBe(false);
  expect(matrixFor(job.strategy.matrix.include, true)).toEqual(matrix);
  expect(job["runs-on"]).toBe("${{ matrix.os }}");
  expect(job["timeout-minutes"]).toBe("${{ matrix.arch == 'x64' && 330 || 135 }}");
  expect(workflow.permissions).toEqual({ contents: "read" });
  expect(job.steps[0].with).toEqual({
    "persist-credentials": false,
    ref: "${{ inputs.target_sha || github.sha }}",
  });
  for (const step of job.steps.filter((step) => step.uses && !step.uses.startsWith("./")))
    expect(step.uses).toMatch(/@[a-f0-9]{40}$/u);
  expect(job.steps.map((step) => step.name)).toEqual(
    expect.arrayContaining([
      "Keep tests off production services",
      "Prepare verified Node process fixture",
      "Prepare production backend composition fixture",
      "Test portable native models",
      "Build and exercise native application",
      "Assemble complete unsigned app and exercise bundled runtime",
      "Verify production network isolation",
    ]),
  );
  expect(
    job.steps.some((step) =>
      step.run?.includes("node scripts/desktop/prepare-codex-keychain-test-fixture.mjs"),
    ),
  ).toBe(true);
  expect(job.steps.find((step) => step.name === "Test portable native models").run).toBe(
    "swift test --disable-automatic-resolution",
  );
  expect(
    job.steps.find((step) => step.name === "Build and exercise native application").run,
  ).toContain("test-without-building");
  expect(
    job.steps.find(
      (step) => step.name === "Assemble complete unsigned app and exercise bundled runtime",
    ).run,
  ).toContain("node scripts/desktop/smoke-runtime.mjs");
  expect(
    job.steps.find(
      (step) => step.name === "Assemble complete unsigned app and exercise bundled runtime",
    ).run,
  ).toMatch(/-configuration Release .*ONLY_ACTIVE_ARCH=YES .* build\n/u);
});

test("the pinned analytics source build is cached and reused by packaging", () => {
  const names = job.steps.map((step) => step.name);
  const restore = job.steps.find((step) => step.name === "Restore pinned desktop analytics build");
  const build = job.steps.find((step) => step.name === "Build pinned desktop analytics library");
  const save = job.steps.find((step) => step.name === "Save pinned desktop analytics build");
  const assemble = job.steps.find(
    (step) => step.name === "Assemble complete unsigned app and exercise bundled runtime",
  );
  expect(restore.uses).toMatch(/^actions\/cache\/restore@/u);
  expect(save.uses).toMatch(/^actions\/cache\/save@/u);
  for (const file of [
    "build-analytics.mjs",
    "analytics-sources.mjs",
    "analytics-notices.mjs",
    "analytics-build.json",
  ])
    expect(restore.with.key).toContain(`scripts/desktop/${file}`);
  expect(restore.with.key).toContain("${{ runner.arch }}");
  expect(restore.with.key).toContain("${{ env.ImageVersion }}");
  // Source archives are re-downloaded on a miss; only the verified build is kept.
  expect(restore.with.path).toContain("!${{ runner.temp }}/desktop-analytics/sources");
  expect(save.with.path).toBe(restore.with.path);
  expect(save.with.key).toBe("${{ steps.analytics-cache.outputs.cache-primary-key }}");
  expect(save.if).toBe(
    "${{ github.ref == 'refs/heads/main' && steps.analytics-cache.outputs.cache-hit != 'true' }}",
  );
  expect(build.run).toContain('--cache "$RUNNER_TEMP/desktop-analytics"');
  expect(assemble.run).toContain('--analytics-cache "$RUNNER_TEMP/desktop-analytics"');
  // Saved before the tests, so a failing test run still keeps the slow build.
  expect(names.indexOf("Save pinned desktop analytics build")).toBeLessThan(
    names.indexOf("Test portable native models"),
  );
  expect(names.indexOf("Restore pinned desktop analytics build")).toBeLessThan(
    names.indexOf("Build pinned desktop analytics library"),
  );
  expect(names.indexOf("Build pinned desktop analytics library")).toBeLessThan(
    names.indexOf("Save pinned desktop analytics build"),
  );
});

test("architecture is checked with configured Node before any dependency or native fixture preparation", () => {
  const index = job.steps.findIndex((step) => step.name === "Verify runner architecture");
  expect(index).toBeGreaterThan(
    job.steps.findIndex((step) => step.uses?.startsWith("actions/setup-node@")),
  );
  expect(index).toBeLessThan(
    job.steps.findIndex((step) => step.name === "Install build dependencies"),
  );
  for (const step of job.steps.filter((step) => step.name?.startsWith("Prepare ")))
    expect(job.steps.indexOf(step)).toBeGreaterThan(index);
  expect(job.steps[index]?.env).toEqual({ EXPECTED_NODE_ARCH: "${{ matrix.arch }}" });
  const restore = job.steps.find((step) => step.name === "Restore SwiftPM packages");
  expect(restore.with.key).toContain("${{ runner.arch }}");
  expect(restore.with["restore-keys"]).toContain("${{ runner.arch }}");
});

test("each architecture retains distinct unsigned app and complete native evidence artifacts", () => {
  const uploads = job.steps.filter(
    (step) =>
      step.uses?.startsWith("actions/upload-artifact@") &&
      step.name !== "Retry unsigned build input upload",
  );
  expect(uploads).toHaveLength(3);
  const names = matrix.flatMap(({ arch }) =>
    uploads.map((step) => {
      expect(step.with.name).toContain("${{ matrix.arch }}");
      return step.with.name.replaceAll("${{ matrix.arch }}", arch);
    }),
  );
  expect(new Set(names).size).toBe(6);
  const coreEvidence = uploads.find(
    (step) => step.name === "Upload partial Core lifecycle observations",
  );
  expect(coreEvidence).toMatchObject({ if: "always()", "continue-on-error": true });
  expect(coreEvidence.with.path).toBe("evidence/readiness-diagnostics/fixture-phase-*/latest.json");
  const coreIndex = job.steps.findIndex((step) => step.id === "core");
  expect(job.steps[coreIndex + 1]).toBe(coreEvidence);
  const unsigned = uploads.find(
    (step) => step.name === "Upload unsigned build input (requires local signing)",
  );
  expect(unsigned.with.path.trim().split("\n")).toEqual([
    "${{ runner.temp }}/Omnesis-unsigned.zip",
    "${{ runner.temp }}/Omnesis-development-unsigned.zip",
    "${{ runner.temp }}/UNSIGNED-BUILD.md",
  ]);
  const assembly = job.steps.find(
    (step) => step.name === "Assemble complete unsigned app and exercise bundled runtime",
  );
  expect(assembly.run).toContain(
    'cp desktop/src/Omnesis.Desktop.MacOS/UNSIGNED-BUILD.md "$RUNNER_TEMP/UNSIGNED-BUILD.md"',
  );
  expect(assembly.run).toContain(
    "--shell-app desktop/src/Omnesis.Desktop.MacOS/build/Build/Products/Debug/Omnesis.app",
  );
  expect(assembly.run).toContain('--out "$RUNNER_TEMP/desktop-development/Omnesis.app"');
  expect(assembly.run).toContain('"$RUNNER_TEMP/Omnesis-development-unsigned.zip"');
  const renderedEvidence = uploads.find(
    (step) => step.name === "Upload native renders and test results",
  );
  expect(renderedEvidence.if).toBe("always()");
  expect(renderedEvidence.with.path.trim().split("\n")).toEqual([
    "/tmp/omnesis-macos-snapshots/",
    "desktop/src/Omnesis.Desktop.MacOS/build/DesktopTests.xcresult",
    "desktop/src/Omnesis.Desktop.MacOS/build/test-runner-signature-after.json",
    "evidence/readiness-diagnostics/",
  ]);
  expect(job.steps.find((step) => step.name === "Verify production network isolation").if).toBe(
    "${{ always() && steps.production-network.outcome == 'success' }}",
  );
});

test.skipIf(process.platform === "win32").each([
  ["arm64", "arm64", 0],
  ["x64", "x64", 0],
  ["arm64", "x64", 1],
  ["x64", "arm64", 1],
])(
  "actual architecture guard shell rejects a mismatched Node (%s expected %s)",
  async (actual, expected, status) => {
    const guard = job.steps.find((step) => step.name === "Verify runner architecture");
    expect(guard).toBeDefined();
    const root = await mkdtemp(join(tmpdir(), "omnesis-desktop-ci-"));
    try {
      const node = join(root, "node");
      const receipt = join(root, "invocation");
      await writeFile(
        node,
        `#!/bin/sh\nprintf '%s\\n' "$*" > "$GUARD_NODE_RECEIPT"\nprintf '%s\\n' '${actual}'\n`,
        { mode: 0o700 },
      );
      await chmod(node, 0o700);
      const result = spawnSync(
        "/bin/bash",
        ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", guard.run],
        {
          cwd: fileURLToPath(new URL("../..", import.meta.url)),
          env: {
            PATH: `${root}:/usr/bin:/bin`,
            EXPECTED_NODE_ARCH: expected,
            GUARD_NODE_RECEIPT: receipt,
          },
          encoding: "utf8",
          timeout: 3000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(status);
      expect(await readFile(receipt, "utf8")).toBe("-p process.arch\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("desktop UI evidence can follow a completed Core failure but packaging requires the actual Core outcome", () => {
  const names = job.steps.map((step) => step.name);
  const core = job.steps.find((step) => step.id === "core");
  expect(core).toMatchObject({
    name: "Test portable native models",
    "continue-on-error": true,
    "working-directory": "desktop/src/Omnesis.Desktop.MacOS",
    run: "swift test --disable-automatic-resolution",
  });
  expect(core).not.toHaveProperty("if");
  const gate = job.steps.find((step) => step.name === "Require successful portable native models");
  expect(gate.if).toBe("${{ !cancelled() }}");
  expect(gate.env).toEqual({ CORE_OUTCOME: "${{ steps.core.outcome }}" });
  expect(gate).not.toHaveProperty("continue-on-error");
  const sequence = [
    "Resolve SwiftPM packages",
    "Test portable native models",
    "Install XcodeGen",
    "Generate native project",
    "Build and exercise native application",
    "Require successful portable native models",
    "Assemble complete unsigned app and exercise bundled runtime",
    "Upload unsigned build input (requires local signing)",
  ];
  for (let index = 1; index < sequence.length; index++) {
    expect(names.indexOf(sequence[index])).toBeGreaterThan(names.indexOf(sequence[index - 1]));
  }
  // Default success gating keeps earlier setup failures from running UI, and any
  // UI/gate failure from assembling or uploading a package.
  const defaultGated = [
    ...job.steps.filter((step) => step.name?.startsWith("Prepare ")),
    ...[
      "Install build dependencies",
      "Resolve SwiftPM packages",
      ...sequence.slice(2, 5),
      ...sequence.slice(6, -1),
    ].map((name) => job.steps.find((step) => step.name === name)),
  ];
  for (const step of defaultGated) {
    expect(step).toBeDefined();
    expect(step, step.name).not.toHaveProperty("if");
    expect(step, step.name).not.toHaveProperty("continue-on-error");
  }
  // The upload keeps default success gating and gets exactly one retry, which
  // fails the job if it fails too.
  const upload = job.steps.find((step) => step.name === sequence.at(-1));
  expect(upload).not.toHaveProperty("if");
  expect(upload).toMatchObject({ id: "unsigned-upload", "continue-on-error": true });
  const uploadIndex = job.steps.indexOf(upload);
  const [wait, retry] = job.steps.slice(uploadIndex + 1, uploadIndex + 3);
  const onFailure = "${{ steps.unsigned-upload.outcome == 'failure' }}";
  expect(wait).toMatchObject({ if: onFailure, run: "sleep 30" });
  expect(retry).toMatchObject({
    name: "Retry unsigned build input upload",
    if: onFailure,
    uses: upload.uses,
    with: { ...upload.with, overwrite: true },
  });
  expect(retry).not.toHaveProperty("continue-on-error");
  expect(
    job.steps.filter((step) => step.with?.name === upload.with.name).map((step) => step.name),
  ).toEqual([upload.name, retry.name]);
});

test.skipIf(process.platform === "win32").each([
  ["success", 0],
  ["failure", 1],
  ["skipped", 1],
  ["cancelled", 1],
  ["", 1],
  ["unknown", 1],
])("actual Core outcome gate accepts only success (%s)", (outcome, status) => {
  const gate = job.steps.find((step) => step.name === "Require successful portable native models");
  const result = spawnSync(
    "/bin/bash",
    ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", gate.run],
    {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: { PATH: "/usr/bin:/bin", CORE_OUTCOME: outcome },
      encoding: "utf8",
      timeout: 3000,
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(status);
  if (status !== 0) expect(result.stderr).toContain("Portable native models did not pass");
});

test.skipIf(process.platform === "win32").each([
  { uiTests: "true", skipped: false },
  { uiTests: "false", skipped: true },
])(
  "the native test run skips only the XCUITest bundle where UI tests are off (%j)",
  async ({ uiTests, skipped }) => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-ui-scope-ci-"));
    try {
      await mkdir(join(root, "build"));
      const step = job.steps.find(
        (candidate) => candidate.name === "Build and exercise native application",
      );
      expect(step.env).toEqual({
        DESKTOP_UI_TESTS: "${{ matrix.ui_tests }}",
        TEST_RUNNER_OMNESIS_SYSTEM_ICONS:
          "${{ matrix.system_icons && 'available' || 'unavailable' }}",
      });
      const result = spawnSync(
        "/bin/bash",
        [
          "--noprofile",
          "--norc",
          "-e",
          "-o",
          "pipefail",
          "-c",
          `
xcodebuild() { if [ "\${@: -1}" = test-without-building ]; then printf '%s\n' "$*" >> "$RECEIPT"; fi; return 0; }
python3() { return 0; }
node() { printf '{}\n'; }
` + step.run,
        ],
        {
          cwd: root,
          env: {
            PATH: "/usr/bin:/bin",
            RECEIPT: join(root, "test-call"),
            DESKTOP_UI_TESTS: uiTests,
          },
          encoding: "utf8",
          timeout: 3000,
        },
      );
      expect(result.status).toBe(0);
      const call = (await readFile(join(root, "test-call"), "utf8")).trim();
      expect(call.endsWith("test-without-building")).toBe(true);
      expect(call.includes("-skip-testing:OmnesisDesktopUITests")).toBe(skipped);
      // A hung test fails on its own within a bounded allowance instead of holding the job.
      expect(call).toContain(
        "-test-timeouts-enabled YES -default-test-execution-time-allowance 180 -maximum-test-execution-time-allowance 300",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("the picture gallery has one job of its own, prepared like the full native job", () => {
  const gallery = workflow.jobs.gallery;
  expect(job.env).toEqual({ DESKTOP_GALLERY: "skip" });
  expect(gallery.env).toEqual({ DESKTOP_GALLERY: "only" });
  expect(gallery.strategy.matrix.include).toEqual([
    { arch: "arm64", os: "macos-26", ui_tests: false, system_icons: true },
  ]);
  const shared = gallery.steps.filter((step) => job.steps.some((other) => other === step));
  expect(gallery.steps.filter((step) => !shared.includes(step)).map((step) => step.name)).toEqual([
    "Upload the pictures",
  ]);
  expect(shared.map((step) => job.steps.indexOf(step))).toEqual(
    shared.map((step) => job.steps.indexOf(step)).toSorted((left, right) => left - right),
  );
  const names = shared.map((step) => step.name);
  for (const step of job.steps.filter((step) => step.name?.startsWith("Prepare ")))
    expect(names).toContain(step.name);
  expect(names).toEqual(
    expect.arrayContaining([
      "Keep tests off production services",
      "Generate native project",
      "Build and exercise native application",
      "Verify production network isolation",
    ]),
  );
  const upload = gallery.steps.find((step) => step.name === "Upload the pictures");
  expect(upload.if).toBe("always()");
  expect(upload.with.name).toBe("macos-desktop-gallery-${{ matrix.arch }}");
});

test.skipIf(process.platform === "win32").each([
  { gallery: "only", classes: true, status: 0 },
  { gallery: "skip", classes: true, status: 0 },
  { gallery: "only", classes: false, status: 1 },
])(
  "every gallery class runs in the gallery job and in no other (%j)",
  async ({ gallery, classes, status }) => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-gallery-ci-"));
    try {
      await mkdir(join(root, "build"));
      const tests = join(root, "Tests/OmnesisDesktopTests");
      await mkdir(tests, { recursive: true });
      await writeFile(join(tests, "DesktopGallery.swift"), "enum DesktopGallery {}\n");
      if (classes)
        for (const name of ["DesktopGalleryAskTests", "DesktopGalleryNotesTests"])
          await writeFile(
            join(tests, `${name}.swift`),
            `@MainActor\nfinal class ${name}: XCTestCase {\n}\n`,
          );
      const script = job.steps.find(
        (step) => step.name === "Build and exercise native application",
      ).run;
      const result = spawnSync(
        "/bin/bash",
        [
          "--noprofile",
          "--norc",
          "-e",
          "-o",
          "pipefail",
          "-c",
          `
xcodebuild() { if [ "\${@: -1}" = test-without-building ]; then printf '%s\n' "$*" >> "$RECEIPT"; fi; return 0; }
python3() { return 0; }
node() { printf '{}\n'; }
` + script,
        ],
        {
          cwd: root,
          env: {
            PATH: "/usr/bin:/bin",
            RECEIPT: join(root, "test-call"),
            DESKTOP_GALLERY: gallery,
          },
          encoding: "utf8",
          timeout: 3000,
        },
      );
      expect(result.status).toBe(status);
      if (status !== 0) {
        expect(result.stderr).toContain("No picture gallery test was found");
        return;
      }
      const call = await readFile(join(root, "test-call"), "utf8");
      expect(call.match(/-(?:only|skip)-testing:OmnesisDesktopTests\/\w+/gu)).toEqual(
        ["DesktopGalleryAskTests", "DesktopGalleryNotesTests"].map(
          (name) => `-${gallery}-testing:OmnesisDesktopTests/${name}`,
        ),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("every gallery test class is written the way the workflow finds it", async () => {
  const folder = new URL(
    "../../desktop/src/Omnesis.Desktop.MacOS/Tests/OmnesisDesktopTests/",
    import.meta.url,
  );
  const files = (await readdir(folder)).filter((name) =>
    /^DesktopGallery\w+Tests\.swift$/u.test(name),
  );
  expect(files.length).toBeGreaterThan(0);
  for (const file of files)
    expect(await readFile(new URL(file, folder), "utf8"), file).toMatch(
      /^final class DesktopGallery[A-Za-z]+Tests: XCTestCase/mu,
    );
});

test.skipIf(process.platform === "win32").each([
  { build: 0, testExit: 0, expected: 0 },
  { build: 0, testExit: 23, expected: 23 },
  { build: 19, testExit: 0, expected: 19 },
])(
  "actual CI build/schema/test chain preserves failure precedence (%j)",
  async ({ build, testExit, expected }) => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-schema-ci-"));
    try {
      await mkdir(join(root, "build"));
      const script = job.steps.find(
        (step) => step.name === "Build and exercise native application",
      ).run;
      const result = spawnSync(
        "/bin/bash",
        [
          "--noprofile",
          "--norc",
          "-e",
          "-o",
          "pipefail",
          "-c",
          `
xcodebuild() { printf '%s\\n' "\${@: -1}" >> "$RECEIPT"; if [ "\${@: -1}" = build-for-testing ]; then return "$BUILD_EXIT"; fi; return "$TEST_EXIT"; }
python3() { printf 'schema\\n' >> "$RECEIPT"; return 77; }
node() { printf '{}\\n'; }
` + script,
        ],
        {
          cwd: root,
          env: {
            PATH: "/usr/bin:/bin",
            RECEIPT: join(root, "steps"),
            BUILD_EXIT: String(build),
            TEST_EXIT: String(testExit),
          },
          encoding: "utf8",
          timeout: 3000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(expected);
      expect((await readFile(join(root, "steps"), "utf8")).trim().split("\n")).toEqual(
        build === 0
          ? ["build-for-testing", "schema", "test-without-building"]
          : ["build-for-testing"],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("the Mac app and its Swift package resolve the same shared Apple sources", async () => {
  const mac = new URL("../../desktop/src/Omnesis.Desktop.MacOS/", import.meta.url);
  const project = parse(await readFile(new URL("project.yml", mac), "utf8"));
  const manifest = await readFile(new URL("Package.swift", mac), "utf8");
  const shared = project.packages.Omnesis.path;
  expect(new URL(shared, mac).href).toBe(new URL("../../ios", import.meta.url).href);
  expect(manifest).toContain(`.package(path: "${shared}")`);
});

test("external AX control app is reachable only from the testing scheme action", async () => {
  const spec = parse(
    await readFile(
      new URL("../../desktop/src/Omnesis.Desktop.MacOS/project.yml", import.meta.url),
      "utf8",
    ),
  );
  const fixture = "OmnesisAXControlFixture";
  const source = "Tests/Fixtures/ExternalAXControlApp.swift";
  const target = spec.targets[fixture];
  expect(target.type).toBe("application");
  expect(target.platform).toBe("macOS");
  expect(target.sources).toEqual([{ path: source }]);
  expect(target.dependencies ?? []).toEqual([]);
  expect(target.settings.base.SKIP_INSTALL).toBe("YES");
  expect(target.settings.base.PRODUCT_BUNDLE_IDENTIFIER).toBe(
    "dev.omnesis.desktop.ax-control-fixture",
  );
  const graph = (roots) => {
    const visited = new Set();
    const pending = [...roots];
    while (pending.length) {
      const name = pending.pop();
      if (visited.has(name)) continue;
      visited.add(name);
      for (const dependency of spec.targets[name]?.dependencies ?? []) {
        if (dependency.target) pending.push(dependency.target);
      }
    }
    return visited;
  };
  for (const scheme of Object.values(spec.schemes)) {
    const entries = Object.entries(scheme.build.targets);
    expect(entries.find(([name]) => name === fixture)?.[1]).toEqual(["test"]);
    for (const action of [
      "run",
      "running",
      "profile",
      "profiling",
      "analyze",
      "analyzing",
      "archive",
      "archiving",
    ]) {
      const roots = entries
        .filter(
          ([, selected]) =>
            selected === "all" || (Array.isArray(selected) && selected.includes(action)),
        )
        .map(([name]) => name);
      expect(graph(roots).has(fixture)).toBe(false);
    }
  }
  // The production application and both existing test bundles keep their source boundaries.
  for (const name of graph(["OmnesisDesktop", "OmnesisDesktopTests", "OmnesisDesktopUITests"])) {
    const current = spec.targets[name];
    for (const item of current.sources ?? []) {
      const path = typeof item === "string" ? item : item.path;
      expect(source === path || source.startsWith(path + "/")).toBe(false);
    }
    expect(JSON.stringify(current.postBuildScripts ?? [])).not.toContain(fixture);
  }
});

test("external AX diagnosis has an independent hosted job and runner-only opt-in", () => {
  const diagnostic = workflow.jobs["external-ax-control"];
  expect(diagnostic["runs-on"]).toBe("${{ matrix.os }}");
  expect(diagnostic.strategy["fail-fast"]).toBe(false);
  expect(matrixFor(diagnostic.strategy.matrix.include, true)).toEqual([
    { arch: "arm64", os: "macos-26", label: "Apple silicon", artifact: "arm64" },
    { arch: "x64", os: "macos-26-intel", label: "Intel", artifact: "intel" },
  ]);
  expect(diagnostic.steps.find((step) => step.name === "Verify runner architecture").env).toEqual({
    EXPECTED_NODE_ARCH: "${{ matrix.arch }}",
  });
  expect(diagnostic["timeout-minutes"]).toBe("${{ matrix.arch == 'x64' && 155 || 20 }}");
  expect(diagnostic).not.toHaveProperty("needs");
  expect(diagnostic["continue-on-error"]).toBe("${{ matrix.arch == 'x64' }}");
  expect(diagnostic).not.toHaveProperty("env");
  expect(diagnostic.steps[0].with).toEqual(job.steps[0].with);
  for (const step of diagnostic.steps.filter((step) => step.uses && !step.uses.startsWith("./")))
    expect(step.uses).toMatch(/@[a-f0-9]{40}$/u);
  const selected = diagnostic.steps.find((step) => step.id === "control-test");
  expect(selected.env).toEqual({ TEST_RUNNER_OMNESIS_EXTERNAL_AX_CONTROL_DIAGNOSTIC: "1" });
  // Intel absorbs the expected diagnostic failure in the step; Apple silicon stays strict.
  expect(selected["continue-on-error"]).toBe("${{ matrix.arch == 'x64' }}");
  expect(selected.run.match(/-only-testing:[^\s]+/gu)).toEqual([
    "-only-testing:OmnesisDesktopUITests/DesktopExternalAXControlUITests/testStandardAppKitThenOwnedOmnesisCanBeQueriedInOneRunnerMethod",
  ]);
  for (const step of [...job.steps, ...diagnostic.steps.filter((step) => step !== selected)]) {
    expect(step.env ?? {}).not.toHaveProperty("TEST_RUNNER_OMNESIS_EXTERNAL_AX_CONTROL_DIAGNOSTIC");
    expect(step.env ?? {}).not.toHaveProperty("OMNESIS_EXTERNAL_AX_CONTROL_DIAGNOSTIC");
  }
  expect(
    diagnostic.steps.some((step) =>
      /swift test|prepare-runtime|smoke-runtime|assemble-app/u.test(step.run ?? ""),
    ),
  ).toBe(false);
  expect(diagnostic.steps.find((step) => step.id === "production-network").run).toBe(
    "scripts/ci/production-network.sh isolate",
  );
  expect(
    diagnostic.steps.find((step) => step.name === "Verify production network isolation").if,
  ).toBe("${{ always() && steps.production-network.outcome == 'success' }}");
  const upload = diagnostic.steps.find(
    (step) => step.name === "Upload diagnostic receipts and XCTest result",
  );
  expect(upload.if).toBe("always()");
  const resultPaths = [...selected.run.matchAll(/-resultBundlePath\s+([^\s]+)/gu)].map(
    (match) => match[1],
  );
  expect(resultPaths).toEqual(["build/ExternalAXControl.xcresult"]);
  expect(upload.with.path.trim().split(/\r?\n/u)).toEqual([
    "evidence/external-ax-control/",
    `${selected["working-directory"]}/${resultPaths[0]}/`,
  ]);
});

test.skipIf(process.platform === "win32").each([
  [{ totalTestCount: 1, passedTests: 1, failedTests: 0, skippedTests: 0 }, 0, 0],
  [{ totalTestCount: 0, passedTests: 0, failedTests: 0, skippedTests: 0 }, 0, 1],
  [{ totalTestCount: 1, passedTests: 0, failedTests: 0, skippedTests: 1 }, 0, 1],
  [{ totalTestCount: 1, passedTests: 0, failedTests: 1, skippedTests: 0 }, 0, 1],
  [{ totalTestCount: 2, passedTests: 2, failedTests: 0, skippedTests: 0 }, 0, 1],
  [{ totalTestCount: 1, passedTests: 1, failedTests: 0, skippedTests: 1 }, 0, 1],
  [{ totalTestCount: 1, passedTests: 1 }, 0, 1],
  ["invalid-json", 0, 1],
  [{ totalTestCount: 1, passedTests: 1, failedTests: 0, skippedTests: 0 }, 17, 1],
])(
  "actual diagnostic summary gate requires precisely one pass (%j, tool %s)",
  async (summary, toolExit, expected) => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-ax-summary-"));
    try {
      const bin = join(root, "bin");
      await mkdir(bin);
      await writeFile(
        join(bin, "xcrun"),
        `#!/bin/sh\nprintf '%s' "$CONTROL_SUMMARY"\nexit "$CONTROL_TOOL_EXIT"\n`,
        { mode: 0o700 },
      );
      const gate = workflow.jobs["external-ax-control"].steps.find(
        (step) => step.name === "Require exactly one passed diagnostic and no skip",
      );
      expect(gate.if).toBe("${{ always() && steps.control-build.outcome == 'success' }}");
      expect(gate["continue-on-error"]).toBe("${{ matrix.arch == 'x64' }}");
      const script = gate.run.split("node --input-type=module <<'NODE'\n")[1].split("\nNODE")[0];
      const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
        cwd: root,
        env: {
          PATH: bin + ":/usr/bin:/bin",
          CONTROL_SUMMARY: typeof summary === "string" ? summary : JSON.stringify(summary),
          CONTROL_TOOL_EXIT: String(toolExit),
        },
        encoding: "utf8",
        timeout: 3000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(expected);
      const receipt = JSON.parse(
        await readFile(join(root, "evidence/external-ax-control/qualification.json"), "utf8"),
      );
      expect(receipt.qualified).toBe(expected === 0);
      expect(receipt.scope).toBe("external-ax-control-diagnostic-only");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32").each([0, 23])(
  "diagnostic signing receipt never masks xcodebuild status %s",
  async (status) => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-ax-status-"));
    try {
      await mkdir(join(root, "evidence/external-ax-control"), { recursive: true });
      await mkdir(join(root, "desktop/src/Omnesis.Desktop.MacOS"), { recursive: true });
      const script = workflow.jobs["external-ax-control"].steps.find(
        (step) => step.id === "control-test",
      ).run;
      const result = spawnSync(
        "/bin/bash",
        [
          "--noprofile",
          "--norc",
          "-e",
          "-o",
          "pipefail",
          "-c",
          `
xcodebuild() { return "$CONTROL_XCODE_STATUS"; }
node() { printf '{}\n'; }
` + script,
        ],
        {
          cwd: join(root, "desktop/src/Omnesis.Desktop.MacOS"),
          env: { PATH: "/usr/bin:/bin", CONTROL_XCODE_STATUS: String(status) },
          encoding: "utf8",
          timeout: 3000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(status);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("an Intel external AX overrun fails a step instead of cancelling the desktop lane", () => {
  const diagnostic = workflow.jobs["external-ax-control"];
  const caps = diagnostic.steps.map((step) => step["timeout-minutes"]);
  for (const cap of caps) expect(Number.isInteger(cap) && cap > 0).toBe(true);
  const intelCap = Number(/x64' && (\d+) \|\|/u.exec(diagnostic["timeout-minutes"])?.[1]);
  // Job setup and post-steps run outside every step cap; keep room for them.
  expect(caps.reduce((sum, cap) => sum + cap, 0) + 15).toBeLessThanOrEqual(intelCap);
});

test("external AX result observation is always nonfatal and uses the retained result", () => {
  const steps = workflow.jobs["external-ax-control"].steps;
  const index = steps.findIndex(
    (step) => step.name === "Export bounded external AX result observations",
  );
  const observation = steps[index];
  expect(observation.if).toBe("always()");
  expect(observation["continue-on-error"]).toBe(true);
  expect(observation["timeout-minutes"]).toBe(2);
  expect(index).toBeGreaterThan(steps.findIndex((step) => step.id === "control-test"));
  expect(index).toBeLessThan(
    steps.findIndex((step) => step.name === "Upload diagnostic receipts and XCTest result"),
  );
  expect(steps.find((step) => step.id === "control-test")["continue-on-error"]).toBe(
    "${{ matrix.arch == 'x64' }}",
  );
  expect(observation.run).toContain(
    "desktop/src/Omnesis.Desktop.MacOS/build/ExternalAXControl.xcresult",
  );
});

test
  .skipIf(process.platform === "win32")
  .each([
    "ok",
    "unsupported-help",
    "incomplete-help",
    "tool-failure",
    "over-limit",
    "missing-result",
  ])("actual bounded result exporter preserves qualification with %s", async (mode) => {
  const root = await mkdtemp(join(tmpdir(), "omnesis-ax-result-observation-"));
  try {
    const bin = join(root, "bin");
    const directory = join(root, "evidence/external-ax-control");
    await mkdir(bin);
    await mkdir(directory, { recursive: true });
    if (mode !== "missing-result")
      await mkdir(
        join(root, "desktop/src/Omnesis.Desktop.MacOS/build/ExternalAXControl.xcresult"),
        {
          recursive: true,
        },
      );
    const qualification = '{"qualified":false,"reason":"original-test-failed"}\n';
    await writeFile(join(directory, "qualification.json"), qualification);
    const tool = join(root, "fake-tool.mjs");
    const calls = join(root, "calls.jsonl");
    await writeFile(
      tool,
      `
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(process.env.CONTROL_TOOL_CALLS, JSON.stringify(args) + "\\n");
if (args[0] !== "xcresulttool") process.exit(99);
if (args[1] === "help") {
  if (process.env.CONTROL_MODE === "unsupported-help") process.exit(17);
  process.stdout.write(process.env.CONTROL_MODE === "incomplete-help" ? "unsupported format" : "--path --test-id --type action");
} else if (process.env.CONTROL_MODE === "tool-failure") {
  process.stderr.write("fictional-private-error-sentinel");
  process.exitCode = 17;
} else if (process.env.CONTROL_MODE === "over-limit") {
  process.stdout.write("x".repeat(2 * 1024 * 1024 + 1));
} else { process.stdout.write('{"fixed":"invented"}'); }
`,
    );
    await writeFile(
      join(bin, "xcrun"),
      '#!/bin/sh\nexec "$CONTROL_NODE" "$CONTROL_TOOL_SCRIPT" "$@"\n',
      { mode: 0o700 },
    );
    const step = workflow.jobs["external-ax-control"].steps.find(
      (candidate) => candidate.name === "Export bounded external AX result observations",
    );
    const script = step.run.split("node --input-type=module <<'NODE'\n")[1].split("\nNODE")[0];
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
      cwd: root,
      env: {
        PATH: bin + ":/usr/bin:/bin",
        CONTROL_NODE: process.execPath,
        CONTROL_TOOL_SCRIPT: tool,
        CONTROL_TOOL_CALLS: calls,
        CONTROL_MODE: mode,
      },
      encoding: "utf8",
      timeout: 5000,
      killSignal: "SIGKILL",
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(await readFile(join(directory, "qualification.json"), "utf8")).toBe(qualification);
    const receipt = JSON.parse(await readFile(join(directory, "result-observation.json"), "utf8"));
    expect(receipt.scope).toBe("external-ax-result-observation-only");
    expect(JSON.stringify(receipt)).not.toContain("fictional-private-error-sentinel");
    const commands =
      mode === "missing-result"
        ? []
        : (await readFile(calls, "utf8"))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
    if (mode === "missing-result") {
      expect(receipt.commands).toEqual([]);
      expect(receipt.reason).toBe("observation-refused");
    } else {
      expect(receipt.commands.map((entry) => entry.name)).toEqual([
        "activities",
        "test-details",
        "action-log",
        "content-availability",
      ]);
      expect(commands.filter((args) => args[1] === "help")).toHaveLength(4);
      const queries = commands.filter((args) => args[1] !== "help");
      expect(queries).toHaveLength(["unsupported-help", "incomplete-help"].includes(mode) ? 0 : 4);
      for (const args of queries)
        expect(args.slice(args.indexOf("--path"), args.indexOf("--path") + 2)).toEqual([
          "--path",
          "desktop/src/Omnesis.Desktop.MacOS/build/ExternalAXControl.xcresult",
        ]);
      for (const args of queries.filter((args) => args.includes("--test-id"))) {
        expect(args.slice(args.indexOf("--test-id"), args.indexOf("--test-id") + 2)).toEqual([
          "--test-id",
          "test://com.apple.xcode/OmnesisDesktop/OmnesisDesktopUITests/DesktopExternalAXControlUITests/testStandardAppKitThenOwnedOmnesisCanBeQueriedInOneRunnerMethod",
        ]);
      }
      expect(receipt.commands.every((entry) => entry.complete === (mode === "ok"))).toBe(true);
      if (mode === "over-limit")
        for (const entry of receipt.commands) {
          expect(entry.toolError).toBe(true);
          expect(entry.bytesRetained).toBeLessThanOrEqual(2 * 1024 * 1024);
          expect(
            (await readFile(join(directory, entry.name + ".json"))).length,
          ).toBeLessThanOrEqual(2 * 1024 * 1024);
        }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native chrome audit is separately selected after the unprimed comparison and retained independently", () => {
  const steps = workflow.jobs["external-ax-control"].steps;
  const audit = steps.find((step) => step.id === "chrome-audit-test");
  expect(audit.if).toBe("${{ !cancelled() && steps.control-build.outcome == 'success' }}");
  expect(audit.env).toEqual({ TEST_RUNNER_OMNESIS_EXTERNAL_AX_CHROME_AUDIT_DIAGNOSTIC: "1" });
  expect(audit["continue-on-error"]).toBe("${{ matrix.arch == 'x64' }}");
  expect(audit.run.match(/-only-testing:[^\s]+/gu)).toEqual([
    "-only-testing:OmnesisDesktopUITests/DesktopExternalAXControlUITests/testNativeChromeParityHasAccessibleDescriptionsHierarchyAndActions",
  ]);
  expect(steps.indexOf(audit)).toBeGreaterThan(
    steps.findIndex((step) => step.name === "Upload diagnostic receipts and XCTest result"),
  );
  for (const step of [...job.steps, ...steps.filter((step) => step !== audit)]) {
    expect(step.env ?? {}).not.toHaveProperty(
      "TEST_RUNNER_OMNESIS_EXTERNAL_AX_CHROME_AUDIT_DIAGNOSTIC",
    );
    expect(step.env ?? {}).not.toHaveProperty("OMNESIS_EXTERNAL_AX_CHROME_AUDIT_DIAGNOSTIC");
  }
  expect(audit.run).toContain(
    "-resultBundlePath build/NativeChromeAuditControl.xcresult test-without-building",
  );
  const gate = steps.find(
    (step) => step.name === "Require exactly one passed chrome audit and no skip",
  );
  expect(gate.if).toBe(audit.if);
  expect(gate["continue-on-error"]).toBe("${{ matrix.arch == 'x64' }}");
  expect(steps.indexOf(gate)).toBeGreaterThan(steps.indexOf(audit));
  const upload = steps.find(
    (step) => step.name === "Upload native chrome audit receipts and XCTest result",
  );
  expect(upload.if).toBe("always()");
  expect(upload.with.path.trim().split(/\r?\n/u)).toEqual([
    "evidence/native-chrome-audit-control/",
    "desktop/src/Omnesis.Desktop.MacOS/build/NativeChromeAuditControl.xcresult/",
  ]);
  expect(upload.with.name).toBe("macos-desktop-native-chrome-audit-control-${{ matrix.artifact }}");
});

test.skipIf(process.platform === "win32").each([
  [{ totalTestCount: 1, passedTests: 1, failedTests: 0, skippedTests: 0 }, 0, 0],
  [{ totalTestCount: 1, passedTests: 0, failedTests: 1, skippedTests: 0 }, 0, 1],
  [{ totalTestCount: 1, passedTests: 0, failedTests: 0, skippedTests: 1 }, 0, 1],
  [{ totalTestCount: 2, passedTests: 2, failedTests: 0, skippedTests: 0 }, 0, 1],
  ["invalid-json", 0, 1],
  [{ totalTestCount: 1, passedTests: 1, failedTests: 0, skippedTests: 0 }, 17, 1],
])(
  "actual chrome audit summary gate preserves the independent baseline (%j, tool %s)",
  async (summary, toolExit, expected) => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-native-chrome-summary-"));
    try {
      const bin = join(root, "bin");
      await mkdir(bin);
      await writeFile(
        join(bin, "xcrun"),
        '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$CHROME_CALLS"\nprintf \'%s\' "$CHROME_SUMMARY"\nexit "$CHROME_TOOL_EXIT"\n',
        { mode: 0o700 },
      );
      const baseline = join(root, "evidence/external-ax-control");
      await mkdir(baseline, { recursive: true });
      const baselineFailure = '{"qualified":false,"reason":"original-baseline-failed"}\n';
      await writeFile(join(baseline, "qualification.json"), baselineFailure);
      const gate = workflow.jobs["external-ax-control"].steps.find(
        (step) => step.name === "Require exactly one passed chrome audit and no skip",
      );
      const script = gate.run.split("node --input-type=module <<'NODE'\n")[1].split("\nNODE")[0];
      const calls = join(root, "calls.txt");
      const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
        cwd: root,
        env: {
          PATH: bin + ":/usr/bin:/bin",
          CHROME_CALLS: calls,
          CHROME_SUMMARY: typeof summary === "string" ? summary : JSON.stringify(summary),
          CHROME_TOOL_EXIT: String(toolExit),
        },
        encoding: "utf8",
        timeout: 3000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(expected);
      const receipt = JSON.parse(
        await readFile(
          join(root, "evidence/native-chrome-audit-control/qualification.json"),
          "utf8",
        ),
      );
      expect(receipt.scope).toBe("native-chrome-audit-control-only");
      expect(receipt.qualified).toBe(expected === 0);
      expect(await readFile(join(baseline, "qualification.json"), "utf8")).toBe(baselineFailure);
      expect((await readFile(calls, "utf8")).trim().split("\n")).toEqual([
        "xcresulttool",
        "get",
        "test-results",
        "summary",
        "--path",
        "desktop/src/Omnesis.Desktop.MacOS/build/NativeChromeAuditControl.xcresult",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32").each([0, 23])(
  "chrome audit signing observation preserves xcodebuild exit %s",
  async (status) => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-native-chrome-status-"));
    try {
      const bin = join(root, "bin");
      const macos = join(root, "desktop/src/Omnesis.Desktop.MacOS");
      await mkdir(bin);
      await mkdir(join(macos, "Tests/Support"), { recursive: true });
      await writeFile(join(bin, "node"), '#!/bin/sh\nexec "$CHROME_NODE" "$@"\n', { mode: 0o700 });
      await writeFile(join(bin, "xcodebuild"), '#!/bin/sh\nexit "$CHROME_XCODE_EXIT"\n', {
        mode: 0o700,
      });
      await writeFile(
        join(macos, "Tests/Support/normalize-test-runner-signature.mjs"),
        "process.exitCode = 19;\n",
      );
      const selected = workflow.jobs["external-ax-control"].steps.find(
        (step) => step.id === "chrome-audit-test",
      );
      const result = spawnSync("/bin/sh", ["-c", selected.run], {
        cwd: macos,
        env: {
          PATH: bin + ":/usr/bin:/bin",
          CHROME_NODE: process.execPath,
          CHROME_XCODE_EXIT: String(status),
        },
        encoding: "utf8",
        timeout: 3000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(status);
      const receipt = JSON.parse(
        await readFile(join(root, "evidence/native-chrome-audit-control/scope.json"), "utf8"),
      );
      expect(receipt.scope).toBe("native-chrome-audit-control-only");
      expect(receipt.fixtureMode).toBe("explicit-native-chrome-parity");
      expect(receipt.execution).toBe("requested");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("both desktop jobs use the release XcodeGen archive", async () => {
  const release = await readFile(
    new URL("../../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  const command = "bash scripts/desktop/install-xcodegen.sh";
  for (const lane of [job, workflow.jobs["external-ax-control"]]) {
    expect(lane.steps.find((step) => step.name === "Install XcodeGen")).toMatchObject({
      run: command,
      "timeout-minutes": 5,
    });
  }
  const script = fileURLToPath(new URL("./install-xcodegen.sh", import.meta.url));
  const source = await readFile(script, "utf8");
  for (const key of ["XCODEGEN_VERSION", "XCODEGEN_SHA256"]) {
    const pin = release.match(new RegExp(key + ": ([a-f0-9.]+)"))?.[1];
    expect(pin).toBeTruthy();
    expect(source).toContain(key + "=" + pin);
  }
});

// The installer is a POSIX shell script that runs only on the macOS desktop runners.
test.runIf(desktopRuntimeHost)("the XcodeGen installer rejects a damaged download", async () => {
  const script = fileURLToPath(new URL("./install-xcodegen.sh", import.meta.url));
  const root = await mkdtemp(join(tmpdir(), "desktop-xcodegen-"));
  try {
    await writeFile(
      join(root, "curl"),
      '#!/bin/sh\nprintf damaged > "$RUNNER_TEMP/xcodegen.zip"\n',
      { mode: 0o755 },
    );
    const path = join(root, "path");
    await writeFile(path, "");
    const result = spawnSync("bash", [script], {
      env: {
        ...process.env,
        PATH: root + ":" + process.env.PATH,
        RUNNER_TEMP: root,
        GITHUB_PATH: path,
      },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("FAILED");
    expect(await readFile(path, "utf8")).toBe("");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the assembled application is driven through its journeys on Apple silicon, away from production", () => {
  const { journeys } = workflow.jobs;
  expect(journeys["runs-on"]).toBe("macos-26");
  expect(journeys["continue-on-error"]).toBeUndefined();
  expect(JSON.stringify(journeys)).not.toContain("secrets.");
  for (const { uses } of journeys.steps)
    if (uses && !uses.startsWith("./")) expect(uses).toMatch(/@[a-f0-9]{40}$/u);
  const order = [
    "production-network.sh isolate",
    "npm-ci.sh",
    "TestAuthority.xcconfig build",
    "prepare-runtime.mjs",
    "prepare-macos-journeys.mjs",
    "macos-journeys.mts",
    "production-network.sh verify",
  ].map((part) => journeys.steps.findIndex((step) => step.run?.includes(part)));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((one, other) => one - other));
  // The native job alone writes the caches that both read.
  expect(journeys.steps.some(({ uses }) => /actions\/cache(?:\/save)?@/u.test(uses ?? ""))).toBe(
    false,
  );
});

test("only the journeys' own build trusts another authority than Apple", async () => {
  const runs = Object.entries(workflow.jobs).flatMap(([name, { steps }]) =>
    steps.filter(({ run }) => run?.includes("TestAuthority")).map(() => name),
  );
  expect(runs).toEqual(["journeys"]);
  for (const file of [
    "desktop/src/Omnesis.Desktop.MacOS/project.yml",
    ".github/workflows/release.yml",
  ])
    expect(await readFile(new URL(`../../${file}`, import.meta.url), "utf8")).not.toContain(
      "TestAuthority",
    );
});
