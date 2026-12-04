// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.pairing

import kotlinx.coroutines.CancellationException

/** The boundary a pairing failed to cross, without carrying its credentials into diagnostics. */
enum class PairingStage {
    PREPARE_DEVICE,
    EXCHANGE,
    SAVE_CREDENTIALS,
    ACTIVATE_SESSION,
}

/** Keeps the original failure available for classification while identifying its pairing stage. */
class PairingOperationException(val stage: PairingStage, cause: Exception) :
    Exception("pairing failed at ${stage.name}", cause)

/** Cancellation keeps its coroutine semantics and never becomes a failed pairing. */
inline fun <T> pairingOperation(stage: PairingStage, operation: () -> T): T = try {
    operation()
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (failure: PairingOperationException) {
    throw failure
} catch (failure: Exception) {
    throw PairingOperationException(stage, failure)
}
