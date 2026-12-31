// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { checkPairingAddresses, NOWHERE } from "./pairing-address-checks.js";

checkPairingAddresses({
  name: "a gateway on its own computer alone, with nothing in front",
  loopbackOnly: true,
  offered: NOWHERE,
  agents: NOWHERE,
  warnedAway: null,
});

checkPairingAddresses({
  name: "a gateway whose port for agents on this computer is taken",
  localMcpTaken: true,
  // Neither can be told to trust a self-signed certificate.
  warnedHere: ["claude-code", "antigravity"],
  offered: { away: [], home: true, thisComputer: false },
  agents: NOWHERE,
  warnedAway: null,
});
