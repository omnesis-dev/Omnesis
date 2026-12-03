// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.notes

import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import java.io.File
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class PendingNoteRecoveryTest {
    @Test fun explicitRecoveryCopiesAudioWithoutConsumingTheQueuedOriginal() = runTest {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val original = File.createTempFile("queued-audio", ".wav", context.cacheDir)
        val destination = File.createTempFile("recovered-audio", ".wav", context.cacheDir)
        val bytes = byteArrayOf(1, 3, 5, 7)
        try {
            original.writeBytes(bytes)
            exportPendingNoteAudio(context.contentResolver, VoiceNoteAudio(original, "audio/wav"), Uri.fromFile(destination))
            assertArrayEquals(bytes, destination.readBytes())
            assertTrue(original.exists())
            assertArrayEquals(bytes, original.readBytes())
        } finally { original.delete(); destination.delete() }
    }
}
