# ── Base ──────────────────────────────────────────────────────────────────────
# Node 24 LTS. This stage compiles and installs the application's native
# dependencies for the target image architecture.
# This stage exists only to compile and install: `python3` + `build-essential`
# are node-gyp's toolchain, needed whenever a native dependency has no prebuilt
# binary for the target platform. The published images below start from a plain
# `node:24-slim` and never carry a compiler.
FROM node:24-slim AS base
# Refuse an unsupported cached base even when an install omits lifecycle scripts.
RUN --mount=type=bind,source=scripts/native-runtime-preflight.mjs,target=/tmp/omnesis-native-runtime-preflight.mjs \
    node /tmp/omnesis-native-runtime-preflight.mjs
# scripts/docker/apt-get-bounded.sh bounds each package download, so a stalled
# mirror fails the build with an error instead of holding it indefinitely.
RUN --mount=type=bind,source=scripts/docker/apt-get-bounded.sh,target=/tmp/apt-get-bounded.sh \
    sh /tmp/apt-get-bounded.sh update \
    && sh /tmp/apt-get-bounded.sh install -y --no-install-recommends \
      ca-certificates python3 build-essential \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ── Compiled runtime closures ─────────────────────────────────────────────────
# One closure serves both daemon images. Both ship the `omnesis` CLI, because
# `docker compose exec <service> omnesis …` is the supported way to drive a
# container install — and `omnesis` depends on both `@omnesis/gateway` and
# `@omnesis/collector`, so its closure already holds everything either image
# needs. That is also why these images are large: the CLI reaches every
# provider package, and neither image can be trimmed without giving up that
# control path.
#
# The full workspace install is its own stage: the compiled closures are built
# from it, and the production-dependency stage below borrows its lockfile-pinned
# patch-package without shipping it.
FROM base AS workspace-install
COPY package.json package-lock.json tsconfig*.json LICENSE ./
COPY packages/ packages/
COPY patches/ patches/
COPY scripts/native-runtime-preflight.mjs scripts/native-vector-compat.mjs scripts/duckdb-extensions.mjs scripts/
# npm builds several native modules at once; without a node directory each
# fetches Node's headers into the same node-gyp cache, and one can read a
# common.gypi another is still writing. The CI wrapper builds against the
# image's own Node headers instead.
COPY scripts/ci/npm-ci.sh scripts/ci/npm-ci.sh
# The wrapper ends an install attempt that outlasts a deadline measured on
# native builders. A build for another architecture runs it under emulation,
# many times slower, so there its attempts stay unbounded.
ARG BUILDPLATFORM
ARG TARGETPLATFORM
RUN if [ "$TARGETPLATFORM" != "$BUILDPLATFORM" ]; then export NPM_CI_ATTEMPT_TIMEOUT_SECONDS=0; fi \
    && sh scripts/ci/npm-ci.sh

FROM workspace-install AS runtime-build
# The provenance digest covers these source inputs before compilation.
COPY Dockerfile .dockerignore ./
COPY scripts/ scripts/
# Node settles its heap near 2 GB on a small builder, which the compiler can
# outgrow. This is the floor the source installer and `omnesis update` give
# the same build (packages/cli/src/update/build-heap.ts). With it the runtime
# closure builds one project per compiler process (scripts/build-projects.mjs),
# whose peak is the largest project's, well inside it; a heap set to 6 GB or
# more with `--build-arg NODE_OPTIONS=...` builds it in one process.
ARG NODE_OPTIONS=--max-old-space-size=3072
RUN node scripts/runtime/stage-runtime.mjs --build \
      --package omnesis --out /opt/omnesis-runtime
# Encrypted analytics needs DuckDB's httpfs extension, and an image must open
# its stores with no network at all. npm ci's postinstall fetched this
# platform's pinned build; this step verifies it against its pin (fetching it
# again if that failed) and fails the build rather than ship without it. The
# staged package carries only the pins, so the verified build is copied in.
RUN node scripts/duckdb-extensions.mjs --package-dir packages/gateway \
    && cp -R packages/gateway/duckdb-extensions/v* /opt/omnesis-runtime/packages/gateway/duckdb-extensions/

# ── Production dependencies ───────────────────────────────────────────────────
# Both images ship the CLI, and the CLI's own dependency tree spans the gateway
# and the collector, so the two production trees resolve identically. Installing
# them once keeps the images consistent and halves the install work.
FROM base AS runtime-dependencies
COPY package.json package-lock.json ./
COPY packages/ packages/
COPY patches/ patches/
COPY scripts/native-runtime-preflight.mjs scripts/native-vector-compat.mjs scripts/duckdb-extensions.mjs scripts/
COPY scripts/ci/npm-ci.sh scripts/ci/npm-ci.sh
COPY scripts/build-projects.mjs scripts/
COPY scripts/runtime/ scripts/runtime/
COPY scripts/release/ scripts/release/
COPY scripts/lib/is-entry-script.mjs scripts/lib/is-entry-script.mjs
# Published builds set this so an image cannot ship without an optional package
# npm dropped without an error, such as DuckDB's platform binary or ffmpeg-static
# (scripts/ci/npm-ci.sh).
ARG NPM_CI_REQUIRE_OPTIONAL=0
# As in the workspace install, an emulated build installs without a deadline.
ARG BUILDPLATFORM
ARG TARGETPLATFORM
# The root prepare hook installs git hooks and the root postinstall runs
# patch-package, a devDependency that `--omit=dev` leaves out. The native-runtime
# compatibility preinstall remains, as do dependency lifecycle scripts.
RUN if [ "$TARGETPLATFORM" != "$BUILDPLATFORM" ]; then export NPM_CI_ATTEMPT_TIMEOUT_SECONDS=0; fi \
    && npm pkg delete scripts.prepare scripts.postinstall \
    && sh scripts/ci/npm-ci.sh --omit=dev --omit=peer \
       --workspace @omnesis/gateway \
       --workspace @omnesis/collector \
       --workspace omnesis \
       --include-workspace-root=false \
    && rm -rf /app/node_modules/typescript \
    && rm -f /app/node_modules/.bin/tsc /app/node_modules/.bin/tsserver
# The patches in patches/ change runtime behavior (among them, the platform
# Baileys advertises when pairing WhatsApp with full history), so the shipped
# tree carries every one. patch-package comes from the workspace
# install, mounted for this step only; a patch that no longer applies fails the
# build.
RUN --mount=type=bind,from=workspace-install,source=/app/node_modules,target=/opt/patch-tooling/node_modules \
    node /opt/patch-tooling/node_modules/patch-package/index.js --error-on-fail

# npm can install a workspace dependency locally when its version differs
# from the hoisted tree. Keep that resolution path in the compiled image.
RUN node --input-type=module -e 'import { stageWorkspaceDependencies } from "./scripts/runtime/stage-runtime.mjs"; stageWorkspaceDependencies("/opt/workspace-dependencies")'

# ── Tailscale helper ──────────────────────────────────────────────────────────
# The Go program the gateway runs, once its owner turns the device on, to join
# their Tailscale network as its own device. Built on the build
# machine and cross-compiled for the image's architecture, so a multi-arch
# build never runs Go under emulation. Statically linked: nothing in the
# runtime image has to match it.
FROM --platform=$BUILDPLATFORM golang:1.27.4-trixie AS tailnet-helper
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
COPY packages/tailnet-helper/go.mod packages/tailnet-helper/go.sum ./
# The module proxy occasionally drops a download mid-stream. Modules already
# fetched stay in the cache, so each further attempt fetches only what is
# missing; a failure that persists still fails the build.
RUN for attempt in 1 2 3; do \
      go mod download && exit 0; \
      echo "go mod download failed (attempt $attempt of 3)" >&2; \
      [ "$attempt" -lt 3 ] && sleep 5; \
    done; \
    exit 1
COPY packages/tailnet-helper/ ./
# The helper carries the gateway's product version.
COPY packages/gateway/package.json /src-gateway/package.json
RUN version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' /src-gateway/package.json)" \
    && test -n "$version" \
    && CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" \
       go build -trimpath -ldflags "-s -w -X main.version=${version}" -o /out/omnesis-tailnet .

# ── Hardened runtime base ─────────────────────────────────────────────────────
# Shared by both daemon images: no JavaScript package managers, a fixed non-root uid/gid,
# and the state directory the daemons own. `curl` is the gateway's healthcheck
# client.
FROM node:24-slim AS runtime-base
# Refuse an unsupported cached base even when an install omits lifecycle scripts.
RUN --mount=type=bind,source=scripts/native-runtime-preflight.mjs,target=/tmp/omnesis-native-runtime-preflight.mjs \
    node /tmp/omnesis-native-runtime-preflight.mjs
# The compiled runtime invokes node directly; JavaScript package managers add
# executable code and dependency trees without serving a production purpose.
# The upgrade applies Debian security fixes published after the node:24-slim
# tag was last rebuilt, so a published image never ships a fixed vulnerability.
# The bounded apt-get is bind-mounted for this step only (see the base stage).
RUN --mount=type=bind,source=scripts/docker/apt-get-bounded.sh,target=/tmp/apt-get-bounded.sh \
    sh /tmp/apt-get-bounded.sh update \
    && sh /tmp/apt-get-bounded.sh upgrade -y --no-install-recommends \
    && sh /tmp/apt-get-bounded.sh install -y --no-install-recommends curl ca-certificates tini \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx \
       /usr/local/bin/corepack /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && groupadd --gid 10001 omnesis \
    && useradd --uid 10001 --gid omnesis --create-home --shell /usr/sbin/nologin omnesis \
    && install -d -m 0700 -o omnesis -g omnesis /var/lib/omnesis
# Config mounts retain their host path, including /root/.config/omnesis for
# root installs. Only this image's root home needs traversal by the daemon.
RUN chmod 0711 /root
WORKDIR /app
# The CLI entry point every image carries. `docker compose exec <service>
# omnesis …` is the supported way to drive an install, so the binary has to be
# on PATH rather than reachable only as a long node invocation.
RUN printf '#!/bin/sh\nexec node /app/packages/cli/dist/index.js "$@"\n' > /usr/local/bin/omnesis \
    && chmod 0555 /usr/local/bin/omnesis
COPY --from=runtime-dependencies /app/node_modules ./node_modules
COPY --from=runtime-dependencies /opt/workspace-dependencies/packages ./packages
ENV HOME=/home/omnesis \
    OMNESIS_CONFIG_DIR=/var/lib/omnesis \
    NODE_ENV=production \
    OMNESIS_RUNTIME_MODE=production \
    OMNESIS_IMAGE_RUNTIME=1 \
    OMNESIS_OAUTH_CALLBACK_HOST=0.0.0.0

# ── Compiled, unprivileged gateway runtime ───────────────────────────────────
# Build with: docker build --target gateway-runtime -t omnesis-gateway-runtime .
FROM runtime-base AS gateway-runtime
COPY --from=runtime-build /opt/omnesis-runtime/packages ./packages
COPY --from=runtime-build --chmod=0555 /app/scripts/seeded-state ./scripts/seeded-state
# Idle until the owner turns on the gateway's own Tailscale device.
COPY --from=tailnet-helper --chmod=0555 /out/omnesis-tailnet /usr/local/bin/omnesis-tailnet
ENV OMNESIS_TAILSCALE_HELPER=/usr/local/bin/omnesis-tailnet
EXPOSE 7600
USER 10001:10001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl --fail --insecure --silent --show-error "https://127.0.0.1:${OMNESIS_GATEWAY_PORT:-7600}/health" >/dev/null || exit 1
ENTRYPOINT ["/app/scripts/seeded-state/entrypoint.sh"]
CMD ["node", "packages/gateway/dist/index.js"]

# ── Compiled, unprivileged collector runtime ─────────────────────────────────
# Build with: docker build --target collector-runtime -t omnesis-collector-runtime .
FROM runtime-base AS collector-runtime
COPY --from=runtime-build /opt/omnesis-runtime/packages ./packages
# The loopback redirect targets the OAuth providers are registered against, so
# an interactive `omnesis sources add` inside the container can complete a
# flow. The collector listens on nothing else: it reaches the gateway over a
# WebSocket it opens itself.
EXPOSE 3000 3001 3002 3003
# Without this the base image's own entrypoint stands, and this image's command
# is the only thing it should run.
ENTRYPOINT []
USER 10001:10001
# No HEALTHCHECK: the collector serves no HTTP health endpoint. Its liveness is
# the WebSocket session it holds with the gateway, which only the gateway can
# attest to, so a probe from inside this container would assert nothing.
CMD ["node", "packages/collector/dist/main.js"]

# ── Gateway and collector in one container ────────────────────────────────────
# The daemons share one durable config directory, including locally scoped
# collector credentials. The collector's existing local bootstrap flow waits
# for the gateway and trusts its persisted certificate; no token enters argv.
FROM gateway-runtime AS combined-runtime
COPY --chmod=0555 scripts/docker/supervisor.mjs /app/scripts/docker/supervisor.mjs
EXPOSE 3000 3001 3002 3003
# tini reaps orphaned provider subprocesses; the supervisor forwards signals
# to both daemon groups and lets the collector drain before the gateway. `-s`
# keeps that working, without a "not running as PID 1" warning, when another
# init runs in front of it (Compose's `init: true`, `docker run --init`).
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "/app/scripts/seeded-state/entrypoint.sh"]
CMD ["node", "/app/scripts/docker/supervisor.mjs"]

# ── Updater ───────────────────────────────────────────────────────────────────
# `omnesis update` replaces the running containers, which is why it is a
# separate image rather than a command inside the daemons. A container cannot
# pull the image it is itself running from, nor restart itself, so the update
# has to be driven from outside the containers being replaced — and neither
# long-running daemon should hold a client for the daemon that supervises it.
# This image is run one-shot and handed the Docker socket for that invocation
# alone. The installer's compose file runs it as the invoking host account,
# with `group_add` for the socket's group, so it never needs root. It derives
# from the gateway runtime because the two share every layer up to here, which
# makes the client below all it adds.
FROM gateway-runtime AS updater
# Pinned, because a moving tag would make two builds of one Omnesis commit ship
# different clients. Both binaries are statically linked, so nothing in this
# image has to match their libc.
COPY --from=docker:28.5.2-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker:28.5.2-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
# The installer renders the host's launcher, and an update brings an older
# install's launcher up to this release by rendering it the same way
# (`install.sh --print-docker-launcher`).
COPY --chmod=0444 scripts/install.sh /app/scripts/install.sh
# The inherited probe curls the gateway's port, which nothing serves here.
HEALTHCHECK NONE
ENTRYPOINT ["/usr/local/bin/omnesis"]
CMD ["update"]
