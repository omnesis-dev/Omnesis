// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import dev.omnesis.android.transport.client.RecordingLibrary
import dev.omnesis.android.transport.http.StepUpConfirm

/** The paired gateway's recordings, and what acting on them from this phone needs. */
class RecordingLibraryAccess(
    val library: RecordingLibrary,
    /** This phone, as the gateway knows it. */
    val deviceId: String?,
    /** Names the pairing it belongs to; what was read through another one is dropped. */
    val pairing: String,
    /** Shows the gateway's page where the owner confirms with their passkey. */
    val confirm: StepUpConfirm,
)

/** Null while unpaired; bound by the app to its live session. */
fun interface RecordingLibraryProvider {
    fun current(): RecordingLibraryAccess?
}
