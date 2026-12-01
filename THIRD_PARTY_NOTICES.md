# Third-Party Notices

Omnesis itself is licensed under **AGPL-3.0-or-later** (see `LICENSE`). This file
is separate from that license: it aggregates the attribution and license notices
for **third-party** code and assets that Omnesis **distributes** — either bundled
directly in this repository, baked into a published `@omnesis/*` npm package, or
included in the Docker image or native desktop application. It exists so that anyone redistributing Omnesis can
satisfy the notice-retention requirements of the permissive licenses (MIT, BSD,
ISC, Apache-2.0, OFL) and the weak-copyleft licenses (MPL-2.0, LGPL-3.0) those
components carry.

It includes a Models.dev catalog notice, a DuckDB httpfs extension notice and eleven sections:

1. **Vendored browser libraries** — minified JS bundles committed under
   `packages/gateway/portal/vendor/` and served by the gateway's web portal.
2. **Bundled fonts** — the Inter typeface shipped with the portal, the iOS app,
   and the Android app.
3. **Bundled icon glyphs** — source-owned SVGs copied from Lucide.
4. **Browser-extension libraries** — code bundled into the Chrome extension.
5. **Docker client binaries** — the Docker CLI and its Compose plugin, copied
   into the published `omnesis-updater` image.
6. **Native runtime dependencies** — SwiftDraw and AndroidSVG renderers.
7. **Runtime npm production dependencies** — the transitive closure of production
   (non-dev) npm packages pulled in by the published `@omnesis/*` packages.
8. **Android Google sign-in dependencies** — Credential Manager and Google's
   identity SDK used by optional Google pairing.
9. **Swift certificate parsing** — Apple's ASN.1 parser used for public-key pinning.
10. **ACME protocol client** — gateway certificate issuance and renewal.
11. **Passkey verification** — account registration and authentication with WebAuthn.

Copyright holders and license identifiers below were verified against each
package's own `LICENSE` file and `package.json` (and, for the vendored bundles,
the upstream project — **not** the license header currently embedded in the
minified file, which is a build artifact and does not reflect the upstream
license). Full license texts are not reproduced inline; each entry points to the
canonical upstream source where the complete text lives.

---

## Transcription vocabulary common-word evidence

`packages/gateway/src/transcribe/vocabulary/common-words-data.ts` contains an
adaptation of **wordfreq 3.1.1** by Robyn Speer and its credited corpus
contributors, from [the pinned PyPI release](https://pypi.org/project/wordfreq/3.1.1/).
Each language retains the first 5,000 lexical entries from its `large` frequency
list (English, French, Spanish, German, Italian, Portuguese, and Dutch), ordered
by frequency, with NFC/lowercase normalization and nonlexical entries omitted.
This is a bounded membership resource, not a port of the full wordfreq API.

The derived data remains **CC-BY-SA-4.0**; it is not relicensed under Omnesis's
AGPL. Its distributable TypeScript module embeds the complete upstream data
attribution and citations, source/version and modification notices, the upstream
Apache code-license notice, and the full CC-BY-SA license text, so compiled npm
packages retain them. Copies are retained under the adjacent `licenses/`
directory. Omnesis's original lookup code is separately AGPL-3.0-or-later.

The upstream attribution credits Google Books Ngrams, the Leeds Internet Corpus,
Wikipedia, ParaCrawl, OPUS/OpenSubtitles, SUBTLEX authors, and the other corpus
contributors cited in the bundled notice. **SUBTLEX is freely available data**;
its authors (including Marc Brysbaert, Boris New, Emmanuel Keuleers, Walter van
Heuven, Pawel Mandera, and their credited coauthors) are credited in full in that
notice. The data license is available at
[Creative Commons Attribution-ShareAlike 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

---

## SQLite Windows shared-memory recovery backport

`patches/better-sqlite3-multiple-ciphers+13.0.3.patch` adapts SQLite's
[Windows shared-memory recovery fix](https://sqlite.org/src/info/7c103a0b7d)
to the encrypted binding's SQLite 3.53.4 amalgamation. The plain binding's
SQLite 3.54.1 already includes the fix. The change resets the
shared-memory header if an existing mapping prevents truncation while SQLite
holds the exclusive initialization lock. This SQLite code remains in the
[public domain](https://sqlite.org/copyright.html); it is not relicensed under
Omnesis's AGPL. The dependency distributions retain their upstream notices.

---

## Codex runtime

The desktop runtime includes **OpenAI Codex 0.171.0**, under **Apache-2.0**.
Its audited source is commit
[`ccf9be8cc458bd6b8336fe84d68d8893f2691a5e`](https://github.com/openai/codex/tree/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e).
The unmodified upstream [license](https://github.com/openai/codex/blob/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e/LICENSE)
and [notice](https://github.com/openai/codex/blob/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e/NOTICE)
are retained under `scripts/desktop/licenses/codex/` and copied to the bundled
runtime's `licenses/codex/`. The notice includes the upstream Ratatui attribution.
These third-party texts are not relicensed under Omnesis's AGPL.

The selected native package also contains separately licensed voice libraries.
Their original `codex-resources/voice/NOTICE.md`, `manifest.json`, `sources.json`
and accompanying license texts remain in that package and are also copied to
`licenses/codex/resources/voice/` in the desktop runtime. These record the
GStreamer, GLib, PCRE2, libffi, Opus, libintl and zlib notices, upstream source
archives, versions, build references and hashes. The LGPL components remain
separate dynamic libraries under their upstream terms. The packaging helper
refuses a different SDK version or missing resource notices instead of silently
omitting them.

---

## Models.dev catalog snapshot

`packages/gateway/models-dev/api.json` is a committed snapshot of the
[Models.dev](https://models.dev) provider/model catalog, generated by the
Models.dev project. Models.dev is licensed under MIT. Its upstream license text
is retained at `packages/gateway/models-dev/LICENSE`; the snapshot source and
checksum are recorded in `packages/gateway/models-dev/snapshot.json`.
`packages/gateway/models-dev/decision.json` is a snapshot of its decision-model
catalog (`api.json?type=decision`) under the same license, recorded in
`packages/gateway/models-dev/decision-snapshot.json`.

Provider SVG logos are fetched by the gateway at runtime and cached locally.
They are not bundled in the repository or published packages. The marks remain
the property of their respective owners; see `TRADEMARKS.md`.

---

## DuckDB httpfs extension

The Docker images carry, and source and package installs fetch at install time,
the signed `httpfs` extension binary DuckDB's extension repository
(`extensions.duckdb.org`) serves for the DuckDB version Omnesis uses, under
`packages/gateway/duckdb-extensions/<version>/<platform>/`. It is redistributed
unmodified; its version and per-platform checksums are pinned in
`packages/gateway/duckdb-extensions/manifest.json`. The extension
([duckdb/duckdb-httpfs](https://github.com/duckdb/duckdb-httpfs)) is licensed under
MIT, copyright the DuckDB Foundation, and statically links OpenSSL, licensed under
Apache-2.0 (<https://www.openssl.org/source/license.html>).

The macOS desktop runtime instead builds DuckDB with `httpfs` and `json` linked into
`libduckdb.dylib`, including static OpenSSL and curl, so its encryption module
can be signed as ordinary native library code. The reviewed source revisions
and checksums are recorded in `scripts/desktop/analytics-build.json`.
[DuckDB](https://github.com/duckdb/duckdb) and `httpfs` retain their MIT licenses;
[OpenSSL](https://github.com/openssl/openssl) retains Apache-2.0;
[curl](https://curl.se/docs/copyright.html) retains its curl license, copyright
Daniel Stenberg and the credited contributors. Original source and vendored
dependency notices are copied without relicensing into the runtime's
`packages/gateway/desktop-analytics-notices/` directory. The original Node
binding's license is also retained. Build provenance records each notice's
checksum and the native library's pre-distribution checksum; code signing
subsequently changes the library bytes covered by the final runtime inventory.

---

## 1. Vendored browser libraries (`packages/gateway/portal/vendor/`)

These are third-party JavaScript libraries bundled locally (via
`packages/gateway/scripts/build-portal-vendor.mjs`, one esbuild bundle per
importmap entry) so the portal makes zero runtime requests to a third-party CDN.
The bundles are minified and committed to the repo, and are therefore
**distributed** by Omnesis. The `SPDX-License-Identifier: AGPL-3.0-or-later`
header currently present at the top of each vendored `.js` file is an artifact of
a repo-wide header pass and is **incorrect** for these files — the authoritative
license for each is listed below.

23 bundle files cover 22 upstream packages (`preact` powers both `preact.js` and
`preact-hooks.js`).

| Bundle file                  | Upstream package           | Version | License               | Copyright holder                                                                                                                                       |
| ---------------------------- | -------------------------- | ------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `codemirror-state.js`        | `@codemirror/state`        | 6.7.6   | MIT                   | Copyright (C) 2018-2021 by Marijn Haverbeke and others                                                                                                 |
| `codemirror-view.js`         | `@codemirror/view`         | 6.43.13 | MIT                   | Copyright (C) 2018-2021 by Marijn Haverbeke and others                                                                                                 |
| `codemirror-language.js`     | `@codemirror/language`     | 6.12.4  | MIT                   | Copyright (C) 2018-2021 by Marijn Haverbeke and others                                                                                                 |
| `codemirror-commands.js`     | `@codemirror/commands`     | 6.11.1  | MIT                   | Copyright (C) 2018-2021 by Marijn Haverbeke and others                                                                                                 |
| `codemirror-search.js`       | `@codemirror/search`       | 6.7.2   | MIT                   | Copyright (C) 2018-2021 by Marijn Haverbeke and others                                                                                                 |
| `codemirror-autocomplete.js` | `@codemirror/autocomplete` | 6.20.3  | MIT                   | Copyright (C) 2018-2021 by Marijn Haverbeke and others                                                                                                 |
| `codemirror-lint.js`         | `@codemirror/lint`         | 6.9.7   | MIT                   | Copyright (C) 2018-2021 by Marijn Haverbeke and others                                                                                                 |
| `codemirror-lang-json.js`    | `@codemirror/lang-json`    | 6.0.2   | MIT                   | Copyright (C) 2018-2021 by Marijn Haverbeke and others                                                                                                 |
| `codemirror-lang-sql.js`     | `@codemirror/lang-sql`     | 6.10.0  | MIT                   | Copyright (C) 2018-2021 by Marijn Haverbeke and others                                                                                                 |
| `lezer-common.js`            | `@lezer/common`            | 1.5.2   | MIT                   | Copyright (C) 2018 by Marijn Haverbeke and others                                                                                                      |
| `lezer-highlight.js`         | `@lezer/highlight`         | 1.2.3   | MIT                   | Copyright (C) 2018 by Marijn Haverbeke and others                                                                                                      |
| `lezer-lr.js`                | `@lezer/lr`                | 1.4.10  | MIT                   | Copyright (C) 2018 by Marijn Haverbeke and others                                                                                                      |
| `lezer-json.js`              | `@lezer/json`              | 1.0.3   | MIT                   | Copyright (C) 2020 by Marijn Haverbeke, Arun Srinivasan, and others                                                                                    |
| `crelt.js`                   | `crelt`                    | 1.0.7   | MIT                   | Copyright (C) 2020 by Marijn Haverbeke                                                                                                                 |
| `style-mod.js`               | `style-mod`                | 4.1.4   | MIT                   | Copyright (C) 2018 by Marijn Haverbeke and others                                                                                                      |
| `w3c-keyname.js`             | `w3c-keyname`              | 2.2.8   | MIT                   | Copyright (C) 2016 by Marijn Haverbeke and others                                                                                                      |
| `marked.js`                  | `marked`                   | 18.0.14 | MIT                   | Copyright (c) 2018+ MarkedJS (https://github.com/markedjs/); Copyright (c) 2011-2018 Christopher Jeffrey (https://github.com/chjj/)                    |
| `preact.js`                  | `preact`                   | 10.29.8 | MIT                   | Copyright (c) 2015-present Jason Miller                                                                                                                |
| `preact-hooks.js`            | `preact` (`preact/hooks`)  | 10.29.8 | MIT                   | Copyright (c) 2015-present Jason Miller                                                                                                                |
| `htm-preact.js`              | `htm` (`htm/preact`)       | 3.1.1   | Apache-2.0            | Copyright (c) Jason Miller and htm contributors                                                                                                        |
| `qrcode.js`                  | `qrcode` (node-qrcode)     | 1.5.4   | MIT                   | Copyright (c) 2012 Ryan Day                                                                                                                            |
| `sql-formatter.js`           | `sql-formatter`            | 15.9.0  | MIT                   | Copyright (c) 2016-2020 ZeroTurnaround LLC; 2020-2021 George Leslie-Waksman and other contributors; 2021-Present inferrinizzard and other contributors |
| `dompurify.js`               | `dompurify`                | 3.4.16  | MPL-2.0 OR Apache-2.0 | Copyright (c) Dr.-Ing. Mario Heiderich, Cure53 and other contributors                                                                                  |

### Full license text pointers

- **MIT-licensed CodeMirror / Lezer components** (`@codemirror/*`, `@lezer/*`,
  `crelt`, `style-mod`, `w3c-keyname`): standard MIT license. Upstream:
  <https://codemirror.net/> and <https://lezer.codemirror.net/> (source at
  <https://github.com/codemirror> / <https://github.com/lezer-parser>).
- **`marked`** — MIT. <https://marked.js.org> / <https://github.com/markedjs/marked>
- **`preact`** — MIT. <https://preactjs.com> / <https://github.com/preactjs/preact>
- **`htm`** — Apache-2.0. <https://github.com/developit/htm> (see the upstream
  `LICENSE` for the full Apache-2.0 text; no separate `NOTICE` file is shipped).
- **`qrcode`** — MIT. <https://github.com/soldair/node-qrcode>
- **`sql-formatter`** — MIT. <https://github.com/sql-formatter-org/sql-formatter>
- **`dompurify`** — dual-licensed **MPL-2.0 OR Apache-2.0**; a redistributor may
  elect either. <https://github.com/cure53/DOMPurify>. The original bundled
  license header is preserved verbatim alongside the bundle at
  `packages/gateway/portal/vendor/dompurify.js.LEGAL.txt`, together with the
  MIT header of the Babel `regenerator-runtime` helper DOMPurify's own build
  inlines.

The MIT, Apache-2.0, and MPL-2.0 license texts are the standard, unmodified texts
available from <https://spdx.org/licenses/> (`MIT`, `Apache-2.0`, `MPL-2.0`).

---

## 2. Bundled fonts

Omnesis bundles the **Inter** variable typeface, shipped at:

- `packages/gateway/portal/fonts/InterVariable.woff2` (web portal)
- `ios/Resources/Fonts/InterVariable.ttf` (iOS app)
- `android/core-designsystem/src/main/res/font/inter_variable.ttf` (Android app)

**Inter** is licensed under the **SIL Open Font License, Version 1.1 (OFL-1.1)**.

> Copyright (c) 2016 The Inter Project Authors (<https://github.com/rsms/inter>)
>
> This Font Software is licensed under the SIL Open Font License, Version 1.1.

**Reserved Font Name:** `"Inter"`. Under OFL-1.1, the Reserved Font Name may not
be used to identify any Modified Version of the font. Any modified or subset build
distributed downstream must be renamed accordingly.

The full OFL-1.1 text is the standard, unmodified license available from
<https://openfontlicense.org/> or <https://spdx.org/licenses/OFL-1.1.html>, and
travels with the upstream project at <https://github.com/rsms/inter>.

---

## 3. Bundled icon glyphs

Source packages, the web portal and the Chrome extension bundle selected SVG glyphs from [Lucide](https://lucide.dev),
including the generic voicemail glyph, the Astroid glyph for agentic browser search,
and the Infinity, Notepad Text, Quote, Info, Sticky Note, User and File Text glyphs
for knowledge links and claim inspection. Lucide is
licensed under ISC:

> Copyright (c) 2026 Lucide Icons and Contributors
>
> Permission to use, copy, modify, and/or distribute this software for any
> purpose with or without fee is hereby granted, provided that the above
> copyright notice and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
> WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
> MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
> SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
> WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
> OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
> CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

Some bundled Lucide glyphs are derived from Feather Icons and retain its MIT
license:

> Copyright (c) 2013-present Cole Bemis
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in
> all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

The complete upstream license is at
<https://github.com/lucide-icons/lucide/blob/main/LICENSE>.

The Wear OS app's button and status glyphs
(`android/wear/src/main/res/drawable/ic_*.xml`, apart from the launcher icon)
are path data from Google's [Material Icons](https://github.com/google/material-design-icons),
licensed under the
[Apache License 2.0](https://github.com/google/material-design-icons/blob/master/LICENSE).

The website footer bundles the X and Discord SVG marks, the portal's
Sources page bundles the Android mark (`packages/gateway/portal/img/android-logo.svg`),
and the portal's Connect an agent dialog bundles the Claude mark
(`packages/gateway/portal/img/agents/claude.svg`), all from
[Simple Icons](https://github.com/simple-icons/simple-icons), released under
[CC0-1.0](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md).

The Connect an agent dialog also bundles three agent icons under the MIT License.
`packages/gateway/portal/img/agents/openclaw.svg`, also embedded in the source
descriptor at `packages/providers/openclaw/src/icons.ts`, is the
[OpenClaw](https://github.com/openclaw/openclaw) interface icon
(`ui/public/favicon.svg`) with its animation removed:

> Copyright (c) 2026 OpenClaw Foundation
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in
> all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

`packages/gateway/portal/img/agents/hermes.png`, also embedded in the source
descriptor at `packages/providers/hermes/src/icons.ts`, is rendered from the
[Hermes Agent](https://github.com/NousResearch/hermes-agent) app icon
(`assets/icon-master.svg`):

> Copyright (c) 2025 Nous Research
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in
> all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

`packages/gateway/portal/img/agents/antigravity.svg` is the Antigravity icon
(`icons/antigravity-color.svg`) from [LobeHub Icons](https://github.com/lobehub/lobe-icons)
(npm package `@lobehub/icons-static-svg` 1.95.1), with its sizing attributes removed:

> Copyright (c) 2023 LobeHub
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in
> all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.
> The marks themselves remain the property of their respective owners; see
> `TRADEMARKS.md`.

The Discord source bundles the path data of the `discord` glyph from
[Simple Icons](https://simpleicons.org) (`packages/providers/discord/src/icons.ts`).
Simple Icons releases its icon files under CC0-1.0
(<https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md>); the mark
itself remains Discord Inc.'s, see `TRADEMARKS.md`.

The Immich source bundles the path data of Immich's logo, `design/immich-logo.svg`
from the Immich repository (<https://github.com/immich-app/immich>), unmodified
(`packages/providers/immich/src/icons.ts`). The Immich repository is licensed under
AGPL-3.0, the license Omnesis is distributed under; the mark itself remains the
Immich team's (FUTO), see `TRADEMARKS.md`.

---

## 4. Browser-extension libraries

Omnesis Browser Capture bundles these MIT-licensed libraries into its local
content-script bundle. The complete copyright and MIT permission notice is also
shipped inside every extension archive as `THIRD_PARTY_NOTICES.txt`.

| Package               | Version | License | Copyright holder                |
| --------------------- | ------- | ------- | ------------------------------- |
| `defuddle`            | 0.19.1  | MIT     | Copyright (c) 2025 Steph Ango   |
| `turndown`            | 7.2.4   | MIT     | Copyright (c) 2017 Dom Christie |
| `turndown-plugin-gfm` | 1.0.2   | MIT     | Copyright (c) 2017 Dom Christie |

Upstream sources: <https://github.com/kepano/defuddle>,
<https://github.com/mixmark-io/turndown>, and
<https://github.com/mixmark-io/turndown-plugin-gfm>.

## 5. Docker client binaries (`omnesis-updater` image)

`omnesis update` on a Docker install runs as a one-shot container that drives
`docker compose` against the host's daemon, so the published `omnesis-updater`
image carries two prebuilt binaries copied from the official `docker:28.5.2-cli`
image. They are redistributed unmodified; neither is present in the
`omnesis-gateway` or `omnesis-collector` images.

| Binary                                                 | Project        | Version                           | License    | Source                            |
| ------------------------------------------------------ | -------------- | --------------------------------- | ---------- | --------------------------------- |
| `/usr/local/bin/docker`                                | Docker CLI     | 28.5.2                            | Apache-2.0 | https://github.com/docker/cli     |
| `/usr/local/libexec/docker/cli-plugins/docker-compose` | Docker Compose | the plugin in `docker:28.5.2-cli` | Apache-2.0 | https://github.com/docker/compose |

Both carry their own `LICENSE` and `NOTICE` upstream; a redistributor of the
image should retain this attribution.

## 6. Native runtime dependencies

The iOS app uses **SwiftDraw 0.29.0** to parse and rasterize provider SVG logos
fetched through the gateway. SwiftDraw is licensed under **zlib**; Copyright
(c) 2019 Simon Whitty. Omnesis does not alter its source. The complete upstream
license and source are at
[SwiftDraw 0.29.0](https://github.com/swhitty/SwiftDraw/blob/0.29.0/LICENSE.txt).

The Android app uses **AndroidSVG 1.4** (`com.caverock:androidsvg-aar`) to
rasterize the gateway's shared Omnesis Lab icons. It is licensed under
**Apache-2.0** and is used without source changes. The complete upstream
[license](https://github.com/BigBadaboom/androidsvg/blob/master/LICENSE)
is available with the source.

The Omnesis Demo iPhone app also uses **WebRTC M155**, distributed as the standalone
**shiguredo-webrtc-build m155.8059.4.1** XCFramework. It contains WebRTC and
its linked third-party libraries, whose respective licenses and copyright
notices are reproduced verbatim in
[`ios/Resources/ThirdParty/WebRTC-LICENSE.md`](ios/Resources/ThirdParty/WebRTC-LICENSE.md)
and bundled with the Omnesis Demo app. The production Omnesis app does not include
WebRTC. The pinned build distribution's
[license](ios/Resources/ThirdParty/WebRTC-Build-LICENSE.txt) and
[notices](ios/Resources/ThirdParty/WebRTC-Build-NOTICE.md) are retained alongside it.
This is the aggregate generated for the upstream binary, not a replacement license
for its components. Omnesis does not modify the framework's code. Its device and
simulator frameworks include the upstream privacy manifest.

The local Swift package wrapper pins the
[release archive](https://github.com/shiguredo-webrtc-build/webrtc-build/releases/tag/m155.8059.4.1)
and its SHA-256 checksum. The
[pinned build source](https://github.com/shiguredo-webrtc-build/webrtc-build/tree/2c8c64dec452ffd05057ae1463d78670619ff81a)
identifies WebRTC commit `5bd86a2f17a35dfc986b87d058f511e45805bd1d` and
uses WebRTC's dependency-based license generator for the iOS SDK build.

## 7. Runtime npm production dependencies

The published `@omnesis/*` packages (and the Docker image, which bakes in their
installed `node_modules`) pull in a transitive closure of third-party npm
packages as **production** (non-`dev`) dependencies. This closure was computed
from `package-lock.json` (lockfile v3) by taking every `node_modules/*` entry not
flagged `dev`, excluding the first-party `@omnesis/*` workspace packages, and
de-duplicating by `name@version`. It includes optional production dependencies
(e.g. platform-specific native binaries), so multiple platform variants of the
same library each appear as a distinct entry.

**540 distinct third-party production packages**, grouped by their declared SPDX
license expression:

| Count | License (as declared in package metadata)            |
| ----: | ---------------------------------------------------- |
|   383 | MIT                                                  |
|    46 | Apache-2.0                                           |
|    30 | ISC                                                  |
|    16 | BSD-3-Clause                                         |
|    14 | MPL-2.0                                              |
|    13 | BSD-2-Clause                                         |
|    10 | LGPL-3.0-or-later                                    |
|     9 | BlueOak-1.0.0                                        |
|     3 | Apache-2.0 AND LGPL-3.0-or-later                     |
|     3 | BSD _(variant unspecified in metadata)_              |
|     2 | Apache 2.0 _(non-normalized spelling of Apache-2.0)_ |
|     1 | Apache-2.0 AND LGPL-3.0-or-later AND MIT             |
|     1 | GPL-3.0                                              |
|     1 | GPL-3.0-or-later                                     |
|     1 | MIT OR EUPL-1.1+                                     |
|     1 | MIT OR GPL-3.0-or-later                              |
|     1 | MIT OR WTFPL                                         |
|     1 | MIT AND Zlib                                         |
|     1 | BSD-2-Clause OR MIT OR Apache-2.0                    |
|     1 | MIT-0                                                |
|     1 | 0BSD                                                 |
|     1 | Unlicense                                            |

The gateway's optional `sherpa-onnx-node` (Apache-2.0), which tells the
speakers of recorded conversations apart, adds itself and its seven
platform-specific native packages (`sherpa-onnx-<platform>`), all Apache-2.0.
The speaker models it runs are not distributed: the gateway downloads them on
first use from Hugging Face, pinned by checksum — the pyannote
segmentation-3.0 model (MIT, CNRS) and the 3D-Speaker ERes2Net base speaker
embedding model (Apache-2.0, Alibaba), both exported to ONNX by the sherpa-onnx
project.

The experimental Telegram provider adds the MTProto client `@mtcute/*`
(`core`, `node`, `file-id`, `tl-runtime`, `wasm`, `html-parser`,
`markdown-parser`) and its `@fuman/*` utilities (`io`, `net`, `node`, `utils`),
all MIT, plus `@types/events` (MIT) as a declared runtime dependency of
`@mtcute/core`.

Multilingual keyword search adds `snowball-stemmers` (ISC, Copyright Oleg
Mazko), the JavaScript build of the Snowball stemming algorithms, used for
Russian and Arabic, and `opencc-js` (MIT, Copyright The nk2028 Project), which
converts Traditional Chinese characters to Simplified. The conversion
dictionaries `opencc-js` ships are built from `opencc-data` and licensed under
Apache-2.0; the package carries that notice in its `THIRD_PARTY_LICENSES.md`
and the license text in `LICENSES/Apache-2.0.txt`.

Confidential inference through Tinfoil adds the Tinfoil SDK `tinfoil` and its
verifier `@tinfoilsh/verifier` (both Apache-2.0, authored by Tinfoil), which
check an enclave's attestation and encrypt requests to it. Their dependencies
are the encrypted HTTP body protocol `ehbp`, `hpke` and `@panva/hpke-noble`
(MIT), the `@noble/*` cryptography libraries (`ciphers`, `curves`, `hashes`,
`post-quantum`, MIT), the Sigstore and TUF verifiers
`@freedomofpress/sigstore-browser` and `@freedomofpress/tuf-browser` (MIT) with
`@freedomofpress/crypto-browser` (Apache-2.0), and, because the SDK also offers
OpenAI and AI SDK clients, `openai`, `@ai-sdk/openai-compatible`,
`@ai-sdk/provider`, `@ai-sdk/provider-utils` and `@workflow/serde` (Apache-2.0)
with `@standard-schema/spec`, `eventsource-parser` and `@types/ws` (MIT) and
`json-schema` (AFL-2.1 OR BSD-3-Clause).

Notes on the non-normalized rows: the two `Apache 2.0` entries (`usearch`,
`qrcode-terminal`) are Apache-2.0; the three bare `BSD` entries (`duck`,
`parse-cache-control`, `url-template`) declare only "BSD" without a variant. The
`BlueOak-1.0.0` entries are the modern permissive license used across the
`isaacs`/npm tooling family (`tar`, `lru-cache`, `minipass`, `path-scurry`, etc.).

The overwhelming majority are permissive (MIT / ISC / BSD / Apache-2.0 /
BlueOak / 0BSD / Unlicense / MIT-0), whose only obligation is retaining the
copyright and permission notice — satisfied by shipping the dependency's own
`node_modules/<pkg>/LICENSE` alongside it, which npm and the Docker build do by
default.

To regenerate this section against the current tree:

```sh
npm ls --omit=dev --all --json > /tmp/prod-tree.json   # or parse package-lock.json
```

**`re2-wasm@1.0.2`** (Apache-2.0): Omnesis installs it modified by
`patches/re2-wasm+1.0.2.patch` (applied by `patch-package` on install), which
makes its `RE2` constructor free the native memory it would otherwise leave on
the module's fixed heap. Apache-2.0 §4(b) requires modified files to carry a
notice of the change; the patch adds one.

**`usearch@2.26.5`** (Apache-2.0): `patches/usearch+2.26.5.patch` adds
Unicode Windows paths, delete-shared memory maps, 64-bit mapped file lengths,
deterministic native reset, and atomic publication while readers retain an old
map. The JavaScript wrapper checks the Windows binding capability. Windows
source builds run `node scripts/ci/build-windows-usearch.mjs` after dependency
installation to compile and prove the modified binding; other platforms keep
their existing native binaries. Modified files retain their upstream notices
and identify these changes.
The patch also modifies the bundled NumKong ARM64 capability header to include
`windows.h` before architecture-dependent SDK headers, and scopes MSVC x86
capability detection to x86 targets. NumKong is Apache-2.0;
its original copyright and license notices remain in the distribution.

### Copyleft and weak-copyleft dependencies (individual callout)

The following distributed dependencies carry copyleft or weak-copyleft licenses
and warrant individual attention from a redistributor. All are
**license-compatible** with Omnesis's own AGPL-3.0-or-later, but each imposes its
own source-availability / notice obligations.

**Strong copyleft (GPL-3.0):**

- **`ffmpeg-static@5.3.0`** — **GPL-3.0-or-later**. Optional production
  dependency of `@omnesis/gateway`; ships prebuilt FFmpeg binaries (used for
  media/audio handling). Distributed as a standalone native binary; corresponding
  source is available from the FFmpeg project. GPL-3.0 is compatible with
  AGPL-3.0-or-later.
- **`libsignal@6.0.0`** — **GPL-3.0**. Production dependency of
  `@omnesis/provider-whatsapp` (Signal-protocol implementation used by the
  WhatsApp integration). Strong copyleft; compatible with AGPL-3.0-or-later.
  Omnesis installs it modified by `patches/libsignal+6.0.0.patch` (applied by
  `patch-package` on install), which removes the library's console diagnostics
  so session state and key material never reach a service log.
- **`jszip@3.10.1`** — dual-licensed **MIT OR GPL-3.0-or-later**. Production
  dependency of `@omnesis/collector`. A redistributor may elect the MIT terms.

**Weak / library copyleft (LGPL-3.0) — the `sharp` / libvips native binaries:**

- Transitive via **`sharp@0.34.5`** (a dependency of
  `@omnesis/provider-whatsapp`, used for image processing). `sharp`'s own
  JavaScript is Apache-2.0, but its bundled **libvips** native binaries are
  LGPL-3.0. The prebuilt binary packages are:
  - `@img/sharp-libvips-{darwin-arm64,darwin-x64,linux-arm,linux-arm64,linux-ppc64,linux-riscv64,linux-s390x,linux-x64,linuxmusl-arm64,linuxmusl-x64}@1.2.4` — **LGPL-3.0-or-later** (10 packages)
  - `@img/sharp-win32-{arm64,ia32,x64}@0.34.5` — **Apache-2.0 AND LGPL-3.0-or-later** (3 packages)
  - `@img/sharp-wasm32@0.34.5` — **Apache-2.0 AND LGPL-3.0-or-later AND MIT** (1 package)

  These ship as separate native binaries; the LGPL-3.0 relinking rights apply to
  the libvips portion.

**File-level copyleft (MPL-2.0):**

- **`@resvg/resvg-js@2.6.2`** and its 12 platform binary packages
  (`@resvg/resvg-js-{android-arm-eabi,android-arm64,darwin-arm64,darwin-x64,linux-arm-gnueabihf,linux-arm64-gnu,linux-arm64-musl,linux-x64-gnu,linux-x64-musl,win32-arm64-msvc,win32-ia32-msvc,win32-x64-msvc}@2.6.2`)
  — all **MPL-2.0**. Production dependency of `@omnesis/gateway` (SVG
  rasterization). 13 packages total.
- **`ical.js@2.2.1`** — **MPL-2.0**. Production dependency of `@omnesis/collector`
  (iCalendar parsing).
- (Also relevant: the vendored **DOMPurify** in Section 1 is MPL-2.0 OR
  Apache-2.0 — a redistributor may elect Apache-2.0.)

  MPL-2.0 is file-level copyleft: the obligation attaches to the MPL-covered
  source files themselves, which remain available from each project upstream. It
  does not extend to the rest of Omnesis.

**Other dual / non-standard expressions (all resolvable to permissive terms):**

- `pako@1.0.11` — MIT AND Zlib (both permissive)
- `@zone-eu/mailsplit@5.4.15` — MIT OR EUPL-1.1+ (a redistributor can use MIT)
- `rc@1.2.8` — BSD-2-Clause OR MIT OR Apache-2.0
- `expand-template@2.0.3` — MIT OR WTFPL
- `fast-sha256@1.3.0` — Unlicense (public domain dedication)
- `tslib@2.8.1` — 0BSD
- `postal-mime@2.7.4` — MIT-0

## 8. Android Google sign-in dependencies

Optional Google pairing in the Android app uses:

- `androidx.credentials:credentials:1.6.0` and
  `androidx.credentials:credentials-play-services-auth:1.6.0`, licensed under
  the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).
  Their metadata is published in Google's Maven repository:
  [Credential Manager POM](https://dl.google.com/dl/android/maven2/androidx/credentials/credentials/1.6.0/credentials-1.6.0.pom)
  and [Play Services adapter POM](https://dl.google.com/dl/android/maven2/androidx/credentials/credentials-play-services-auth/1.6.0/credentials-play-services-auth-1.6.0.pom).
- `com.google.android.libraries.identity.googleid:googleid:1.1.1`, whose
  [published POM](https://dl.google.com/dl/android/maven2/com/google/android/libraries/identity/googleid/googleid/1.1.1/googleid-1.1.1.pom)
  declares the [Android Software Development Kit License](https://developer.android.com/studio/terms.html).

These dependencies are resolved through Gradle; their source is not vendored or
relicensed under Omnesis's AGPL header. Google sign-in is disabled without the
configured OAuth registrations; QR and manual pairing remain available.

## 9. Swift certificate parsing

Strict public-key pinning uses Apple's `swift-asn1` 1.7.4 to parse the complete
certificate SubjectPublicKeyInfo. It is licensed under the
[Apache License 2.0](https://github.com/apple/swift-asn1/blob/1.7.4/LICENSE.txt).
The dependency is resolved through Swift Package Manager; its source is not
vendored or relicensed under Omnesis's AGPL header.

## 10. ACME protocol client

Optional gateway certificate provisioning uses `acme-client` 5.4.0, licensed
under the [MIT License](https://github.com/publishlab/node-acme-client/blob/master/LICENSE).
The npm lockfile records its transitive dependency licenses. Its source is
resolved through npm, rather than vendored or relicensed under Omnesis's AGPL
header. ACME account and gateway TLS private keys remain on the gateway.

## 11. Passkey verification

Optional account passkeys use `@simplewebauthn/server` 14.1.0, licensed under
the MIT License, copyright (c) 2020 Matthew Miller. The dependency and its
transitive dependencies are resolved through npm; their upstream license files
remain in the installed packages. Authenticator private keys remain with the
user's credential provider. Omnesis stores public credential records only.

## 12. Tailscale helper (`omnesis-tailnet`)

The gateway image includes `omnesis-tailnet`, and a source install's build
builds it (`npm run build`, or `npm run tailnet-helper:build` alone), with the Go
toolchain installed on the machine or the official Go release it downloads from
go.dev and checks against its published SHA-256 (BSD-3-Clause, The Go Authors;
used to build, not shipped). It is a Go program the gateway runs once its
owner turns on the gateway's own Tailscale device. It is a statically
linked binary built from `packages/tailnet-helper/` (AGPL-3.0-or-later) and the
Go modules below, resolved through `packages/tailnet-helper/go.sum`, together
with the Go standard library (BSD-3-Clause, The Go Authors). None of them is
vendored or relicensed under Omnesis's AGPL header; each module's license file
travels with its source in the Go module cache.

| Module                                                                                         | License      |
| ---------------------------------------------------------------------------------------------- | ------------ |
| `tailscale.com` (tsnet and its client libraries)                                               | BSD-3-Clause |
| `github.com/tailscale/go-winio` (Windows named-pipe transport)                                 | MIT          |
| `github.com/tailscale/wireguard-go`                                                            | MIT          |
| `github.com/tailscale/hujson`, `github.com/tailscale/peercred`                                 | BSD-3-Clause |
| `github.com/tailscale/web-client-prebuilt`                                                     | BSD-3-Clause |
| `gvisor.dev/gvisor`                                                                            | Apache-2.0   |
| `golang.org/x/crypto`, `net`, `oauth2`, `sync`, `sys`, `term`, `text`, `time`, `exp`           | BSD-3-Clause |
| `filippo.io/edwards25519`, `github.com/hdevalence/ed25519consensus`                            | BSD-3-Clause |
| `github.com/go-json-experiment/json`, `github.com/klauspost/compress`, `go4.org/netipx`        | BSD-3-Clause |
| `github.com/creachadair/msync`, `github.com/godbus/dbus/v5`, `github.com/huin/goupnp`          | BSD-2-Clause |
| `github.com/fxamacker/cbor/v2`, `github.com/gaissmai/bart`, `github.com/x448/float16`          | MIT          |
| `github.com/jsimonetti/rtnetlink`, `github.com/mdlayher/netlink`, `github.com/mdlayher/socket` | MIT          |
| `github.com/mitchellh/go-ps`                                                                   | MIT          |
| `github.com/coder/websocket`                                                                   | ISC          |
| `github.com/golang/groupcache`, `github.com/google/btree`, `go4.org/mem`                       | Apache-2.0   |
| `github.com/pires/go-proxyproto`, `github.com/safchain/ethtool`                                | Apache-2.0   |

`go version -m omnesis-tailnet` lists the exact module versions in a given
binary.

The local network test tools under `scripts/tailnet-test/control/` also build
the pinned Tailscale SDK test coordinator and official CLI. Their dependencies
are resolved separately in that directory's `go.mod` and `go.sum`; upstream
sources and license notices remain in the Go module cache. These test tools are
not included in the published Omnesis packages.

---

_This document is a compliance aid, not legal advice. Redistributors should
verify obligations against each component's own `LICENSE` file, which travels
with the source and the installed `node_modules`._

## Google sign-in artwork

Google LLC retains the rights to the original Google G artwork bundled in the portal, native sign-in buttons and relay discovery page. Source: [official sign-in mark](https://developers.google.com/static/identity/images/g-logo.png). Its use is governed by Google's [Sign in with Google branding guidelines](https://developers.google.com/identity/branding-guidelines), rather than this repository's AGPL license. The artwork is copied without modification.
