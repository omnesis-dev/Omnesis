# The container owns its certificate store, resolver and every test process.
ARG NODE_REPOSITORY=node
FROM ${NODE_REPOSITORY}:24.22.1-bookworm@sha256:d862bb5d082c5ae0210ac07e8c0344cb8cf7bef6d78e9b8c50c179da923108ea
ARG PLAYWRIGHT_VERSION=1.65.0
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/desktop-account-browsers
RUN npm install --prefix /opt/account-test --ignore-scripts --no-audit --no-fund "playwright@${PLAYWRIGHT_VERSION}" \
  && /opt/account-test/node_modules/.bin/playwright install --with-deps chromium \
  && rm -rf /var/lib/apt/lists/*
