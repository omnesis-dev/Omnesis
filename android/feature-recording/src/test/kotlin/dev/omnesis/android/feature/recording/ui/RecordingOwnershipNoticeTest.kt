// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import dev.omnesis.android.feature.recording.OutboxSession
import dev.omnesis.android.feature.recording.ui.RecordingViewModel.Companion.toRecent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RecordingOwnershipNoticeTest {
    private val session = OutboxSession(
        id = "queued", title = "Design discussion", startedAt = "2026-03-02T09:00:00Z",
        startedTimeZoneId = "UTC", startedUtcOffsetSeconds = 0, language = "en",
        chunkCount = 1, endedAt = "2026-03-02T09:01:00Z", created = false,
        finished = false, refusal = null, ownerKey = "gateway-a",
    )

    @Test fun heldAudioShowsRecoveryInsteadOfPromisingAnUpload() {
        val held = session.toRecent(1, ownerKey = "gateway-b").status as RecentRecording.Status.Refused
        assertTrue(held.reason.contains("original gateway"))
        assertTrue(held.reason.contains("stays on this phone"))
        assertEquals(RecentRecording.Status.Uploading(1), session.toRecent(1, ownerKey = "gateway-a").status)
    }

    @Test fun legacyAudioShowsAnExplicitLocalCopyRemedy() {
        val held = session.copy(ownerKey = null).toRecent(1, ownerKey = "gateway-b").status as RecentRecording.Status.Refused
        assertTrue(held.reason.contains("delete this local copy"))
        assertTrue(held.reason.contains("make a new recording"))
    }
}
