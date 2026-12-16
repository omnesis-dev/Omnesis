# The dedicated-account gateway under real systemd: Ubuntu with systemd as its
# first process, a Node 24 under /usr/local that only root can change, and a
# local git repository holding releases of the checkout this image is built
# from. scripts/docker-e2e/systemd/run.sh boots it privileged and runs
# scenario.sh inside it.
FROM node:24-bookworm AS node

FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive

# Keep noble-security indexes on security.ubuntu.com. When a server has the
# index before its .deb files, APT can fetch the same verified bytes elsewhere.
# The ports archive on non-amd64 images keeps its existing sources.
COPY scripts/docker-e2e/systemd/security-mirrors.txt /etc/apt/security-mirrors.txt

# systemd and dbus for the service manager; git to fetch releases; a compiler
# toolchain for native modules without a prebuilt binary; sudo, because an
# operator runs the admin command through it; curl and procps for the
# scenario's probes. apt retries a failed mirror request instead of failing
# the build on one dropped connection, and scripts/docker/apt-get-bounded.sh
# fails a stalled mirror instead of hanging.
RUN --mount=type=bind,source=scripts/docker/apt-get-bounded.sh,target=/tmp/apt-get-bounded.sh \
  printf 'Acquire::Retries "5";\n' > /etc/apt/apt.conf.d/80-retries \
  && sed -i -E 's|^URIs: https?://security[.]ubuntu[.]com/ubuntu/?$|URIs: mirror+file:/etc/apt/security-mirrors.txt|' /etc/apt/sources.list.d/ubuntu.sources \
  && sh /tmp/apt-get-bounded.sh update \
  && sh /tmp/apt-get-bounded.sh install -y --no-install-recommends \
    systemd systemd-sysv dbus ca-certificates curl git python3 make g++ procps sudo \
  && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=node /usr/local/include/node /usr/local/include/node
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
  && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
  && node --version && npm --version

# The login account's own checkout, with its dependencies, for its collector.
# Installing it also fills the npm cache the release builds start from. The CI
# wrapper builds native modules against Node's headers, copied above, and fails
# the build when npm drops an optional package such as DuckDB's binary, which
# neither the checkout nor the cache could then supply.
COPY . /src
RUN cd /src \
  && NPM_CI_REQUIRE_OPTIONAL=1 sh scripts/ci/npm-ci.sh --no-audit --no-fund \
    --cache /var/cache/omnesis-npm-seed \
  && chmod -R a+rX /src /var/cache/omnesis-npm-seed

# The repository root fetches releases from:
#   lane-a  this checkout
#   lane-b  one commit later
#   lane-c  a release whose gateway exits as it starts, to prove the rollback
#   lane-d  one commit after lane-b, to interrupt while it builds
# Automatic gc is off: a checkout this size passes git's loose-object
# threshold, and a commit would then pack in the background while the
# working repository is being removed.
RUN git config --global user.name "Omnesis lane" \
  && git config --global user.email lane@example.com \
  && git config --global init.defaultBranch main \
  && git config --global gc.auto 0 \
  && git config --global maintenance.auto false \
  && mkdir /srv/work \
  && (cd /src && tar --exclude=node_modules -cf - .) | tar -xf - -C /srv/work \
  && cd /srv/work \
  && git init -q && git add -A && git commit -q -m "lane a" && git tag lane-a \
  && printf 'lane b\n' > LANE.txt && git add LANE.txt && git commit -q -m "lane b" && git tag lane-b \
  && git checkout -q -b broken \
  && sed -i '1a if (process.argv.includes("serve")) process.exit(3);' packages/cli/src/index.ts \
  && git commit -qam "lane c: the gateway exits as it starts" && git tag lane-c \
  && git checkout -q main \
  && printf 'lane d\n' > LANE.txt && git commit -qam "lane d" && git tag lane-d \
  && git clone -q --bare /srv/work /srv/omnesis.git \
  && rm -rf /srv/work

STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
