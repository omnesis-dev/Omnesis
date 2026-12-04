// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.pairing

import kotlinx.coroutines.CancellationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class PairingOperationExceptionTest {
    @Test
    fun activationRecordsTheFailedStageWithoutCopyingExceptionDetails() {
        val original = IllegalStateException("synthetic confidential detail")
        val failure = runCatching {
            pairingOperation(PairingStage.ACTIVATE_SESSION) { throw original }
        }.exceptionOrNull() as PairingOperationException
        assertEquals(PairingStage.ACTIVATE_SESSION, failure.stage)
        assertEquals("pairing failed at ACTIVATE_SESSION", failure.message)
        assertSame(original, failure.cause)
    }

    @Test
    fun aBoundaryPreservesCancellationAndTheOriginalFailureStage() {
        val cancelled = CancellationException("synthetic cancellation")
        val staged = PairingOperationException(PairingStage.EXCHANGE, IllegalStateException("synthetic failure"))
        for (original in listOf(cancelled, staged)) {
            val failure = runCatching {
                pairingOperation(PairingStage.ACTIVATE_SESSION) { throw original }
            }.exceptionOrNull()
            assertSame(original, failure)
        }
    }
}
