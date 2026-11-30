// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.setup.flow

import dev.omnesis.android.transport.HostedSourceOptIn

/**
 * The phone's local source state across pairings: every source's switch and
 * choices, and the setup record, kept for the device id they were made on.
 *
 * Unpairing stops collection and keeps that state. The gateway keeps the
 * device's sources and per-device cursors, so a pairing that lands on the same
 * device id carries on from where it stopped. A pairing that lands on another
 * id — another gateway, or a gateway that made this phone a new device — starts
 * from every source's defaults and is offered setup again.
 */
class LocalSourceState(
    private val record: PhoneSetupRecord,
    private val optIns: () -> Collection<HostedSourceOptIn>,
) {
    /** The phone unpaired: nothing collects any more, and what it chose stays for its device. */
    fun unpaired() {
        optIns().forEach { optIn -> runCatching { optIn.stopCollection() } }
    }

    /**
     * Settles the state for a session paired as [deviceId], after the previous
     * session was torn down and before the new one is built. A new pairing to
     * another device clears it, after [resetSteps] has ended what setup was
     * doing; a new pairing to the same device, or a repair whatever device id
     * it names, restarts the background work of the sources that are on. An
     * install already paired before its state had an owner keeps it.
     */
    fun settle(deviceId: String?, resetSteps: () -> Unit) {
        if (!record.pairingPending) {
            if (record.localStateDeviceId == null) record.claimLocalState(deviceId)
            return
        }
        if (pairingStartsClean(true, record.repairing, record.localStateDeviceId, deviceId)) {
            resetSteps()
            optIns().forEach { optIn -> runCatching { optIn.forget() } }
            record.clear()
        } else {
            optIns().forEach { optIn -> runCatching { optIn.restartCollection() } }
        }
        record.claimLocalState(deviceId)
        record.finishPairing()
    }
}
