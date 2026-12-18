// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { inventoryBundle } from "../desktop/native-inventory.mjs";
import { checkDesktopPeer } from "../runtime/desktop-peer.mjs";

test.skipIf(process.platform === "win32")(
  "only a verified native Desktop launcher receives the isolated headless profile and status frame",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-peer-test-"));
    try {
      const source = join(root, "Desktop");
      // macOS often exposes its temporary directory through a symlink.
      const home = join(root, "gateway");
      await mkdir(join(root, "physical-home"));
      await symlink("physical-home", home);
      const gateway = { home, config: join(home, "config") };
      await mkdir(source);
      await mkdir(gateway.config, { recursive: true });
      const launcher = join(source, "runtime-exec");
      await writeFile(
        launcher,
        `#!/bin/sh
set -eu
test "$1" = --node
test "$3" = desktop
test "$4" = bridge
test "$OMNESIS_CONFIG_DIR" = "$HOME/config"
test "$OMNESIS_RUNTIME_MODE" = test
test "$OMNESIS_TELEMETRY" = 0
test "$OMNESIS_GATEWAY_URL" = https://127.0.0.1:18751
read -r request
test "$request" = '{"version":1,"id":"isolation","command":"status"}'
echo '{"version":1,"id":"isolation","ok":true,"result":{"phase":"welcome"}}'
if read -r again; then exit 1; fi
`,
        { mode: 0o700 },
      );
      const manifest = {
        productVersion: "1.0.0",
        architecture: process.arch,
        runtimeLauncher: "runtime-exec",
        inventory: await inventoryBundle(source, process.arch),
      };
      await writeFile(join(source, "desktop-runtime.json"), JSON.stringify(manifest));
      await checkDesktopPeer(source, gateway, "https://127.0.0.1:18751", "1.0.0");
      // DesktopRuntimeUsageLease rejects a shared parent even if the payload is private.
      expect((await stat(join(home, "runtime-cache"))).mode & 0o777).toBe(0o700);
      await rm(join(gateway.home, "runtime-cache"), { recursive: true, force: true });
      await writeFile(launcher, "#!/bin/sh\nexit 1\n");
      await expect(
        checkDesktopPeer(source, gateway, "https://127.0.0.1:18751", "1.0.0"),
      ).rejects.toThrow(/inventory/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
