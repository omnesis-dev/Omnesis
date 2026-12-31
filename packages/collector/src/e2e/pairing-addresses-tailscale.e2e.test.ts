// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { checkPairingAddresses, HOSTED, TAILNET } from "./pairing-address-checks.js";

checkPairingAddresses({
  name: "a Tailscale certificate, published to the Internet with Funnel",
  certified: TAILNET,
  tailscale: { port: 443, funnel: true },
  homeAgents: true,
  offered: { away: [`https://${TAILNET}`], home: false, thisComputer: false },
  reach: "Works from anywhere, with or without Tailscale",
  agents: { away: [`https://${TAILNET}`], home: false, thisComputer: false },
  warnedAway: [],
});

checkPairingAddresses({
  name: "a self-signed gateway Tailscale publishes to the tailnet on another port",
  tailscale: { port: 8443, funnel: false },
  offered: { away: [`https://${TAILNET}:8443`], home: true, thisComputer: false },
  reach: "as long as Tailscale is connected",
  agents: { away: [`https://${TAILNET}:8443`], home: false, thisComputer: true },
  warnedAway: HOSTED,
});
