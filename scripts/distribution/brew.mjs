// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { desktopReleaseArtifacts } from "../release/desktop-artifacts.mjs";
import { receipt } from "./archives.mjs";

export function buildTap({ archives, output, version, baseUrl, desktop, revision, local }) {
  const targets = (platform) => archives.filter((a) => a.platform === platform);
  if (local) {
    if (
      desktop ||
      revision ||
      archives.length !== 1 ||
      archives[0].platform !== process.platform ||
      archives[0].architecture !== process.arch
    )
      throw new Error("A local test tap requires only the current runtime");
  } else if (targets("darwin").length !== 2 || targets("linux").length === 1) {
    throw new Error("Provide both Mac archives and, if included, both Linux archives");
  }
  const sources = (platform) =>
    targets(platform)
      .map(
        ({ architecture, name, sha256 }) => `    on_${architecture === "arm64" ? "arm" : "intel"} do
      url "${baseUrl}/${name}"
      sha256 "${sha256}"
    end`,
      )
      .join("\n");
  mkdirSync(join(output, "Formula"));
  writeFileSync(
    join(output, "Formula", "omnesis.rb"),
    `class Omnesis < Formula
  desc "Index and search a private library from your own computers"
  homepage "https://omnesis.dev"
  version "${version}"
  license "AGPL-3.0-or-later"

  on_macos do
${sources("darwin")}
  end

${
  targets("linux").length
    ? `  on_linux do
${sources("linux")}
  end`
    : "  depends_on :macos"
}

  def install
    libexec.install buildpath.children
    receipt = libexec/"${receipt}"
    receipt.unlink
    receipt.write '{"format":1,"method":"brew"}'
    # Keep Homebrew's Mach-O relocation from invalidating DuckDB's signed trailer.
    if OS.mac?
      Dir[libexec/"packages/gateway/duckdb-extensions/**/*.duckdb_extension"].each do |extension|
        system "/usr/bin/gzip", "-n", extension
      end
    end
    bin.install_symlink libexec/"bin/omnesis"
  end

  def post_install
    return unless OS.mac?

    Dir[libexec/"packages/gateway/duckdb-extensions/**/*.duckdb_extension.gz"].each do |archive|
      system "/usr/bin/gunzip", archive
    end
  end

  def caveats
    "Run omnesis setup as your own user to configure the gateway or collector."
  end

  test do
    ENV["OMNESIS_RUNTIME_MODE"] = "test"
    ENV["OMNESIS_GATEWAY_URL"] = "https://127.0.0.1:1"
    ENV["OMNESIS_TELEMETRY"] = "off"
    assert_equal version.to_s, shell_output("#{bin}/omnesis --version").strip
  end
end
`,
  );
  if (!desktop && !revision) return;
  if (!desktop || !revision) throw new Error("Cask requires --desktop-artifacts and --revision");
  const installers = desktopReleaseArtifacts(realpathSync(desktop), { version, sha: revision }, [
    "macos",
  ]);
  if (installers.length !== 2) throw new Error("Cask requires verified signed desktop installers");
  const digest = (arch) => installers.find((d) => d.architecture === arch).sha256;
  mkdirSync(join(output, "Casks"));
  writeFileSync(
    join(output, "Casks", "omnesis.rb"),
    `cask "omnesis" do
  arch arm: "arm64", intel: "x64"

  version "${version}"
  sha256 arm:   "${digest("arm64")}",
         intel: "${digest("x64")}"

  url "${baseUrl}/Omnesis-#{version}-macos-#{arch}.dmg"
  name "Omnesis"
  desc "Search your private library"
  homepage "https://omnesis.dev"

  auto_updates true

  app "Omnesis.app"
end
`,
  );
}
