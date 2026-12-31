// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { checkPairingAddresses, DOMAIN } from "./pairing-address-checks.js";

checkPairingAddresses({
  name: "a gateway on its own computer alone, behind a reverse proxy",
  loopbackOnly: true,
  proxied: true,
  offered: { away: [`https://${DOMAIN}`], home: false, thisComputer: true },
  reach: `can reach ${DOMAIN}`,
  agents: { away: [`https://${DOMAIN}`], home: false, thisComputer: true },
  warnedAway: [],
});

checkPairingAddresses({
  name: "a certificate for the owner's domain, which points at the gateway's own port",
  certified: DOMAIN,
  ownDomain: true,
  homeAgents: true,
  offered: { away: [`https://${DOMAIN}:{port}`], home: false, thisComputer: false },
  reach: `can reach ${DOMAIN}`,
  agents: { away: [`https://${DOMAIN}:{port}`], home: false, thisComputer: false },
  // ChatGPT dials port 443 alone.
  warnedAway: ["chatgpt"],
});
