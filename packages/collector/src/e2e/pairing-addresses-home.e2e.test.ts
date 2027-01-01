// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { checkPairingAddresses, NOWHERE } from "./pairing-address-checks.js";

checkPairingAddresses({
  name: "a new gateway, with its own self-signed certificate",
  offered: { away: [], home: true, thisComputer: false },
  agents: NOWHERE,
  warnedAway: null,
});

checkPairingAddresses({
  name: "a self-signed gateway that lets agents in on the home network",
  homeAgents: true,
  offered: { away: [], home: true, thisComputer: false },
  agents: { away: [], home: true, thisComputer: true },
  warnedAway: null,
});
