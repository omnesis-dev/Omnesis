// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos.setup

import dev.omnesis.android.feature.photos.PhotosAccess
import dev.omnesis.android.setup.flow.SetupOutcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotosSetupOutcomeTest {
    @Test
    fun fullAccessIsOnAndASelectionIsLimitedNotAFailure() {
        assertEquals(SetupOutcome.On, photosSetupOutcome(PhotosAccess.FULL))
        assertEquals(SetupOutcome.Limited, photosSetupOutcome(PhotosAccess.LIMITED))
        assertEquals(SetupOutcome.NotAllowed, photosSetupOutcome(PhotosAccess.DENIED))
    }

    @Test
    fun theSettingsStepsNameThePermissionAsTheRunningAndroidShowsIt() {
        assertEquals("In Settings, tap Permissions, then Photos and videos, and choose Allow all.", photosSettingsSteps(34))
        assertEquals("In Settings, tap Permissions, then Photos and videos, and choose Allow.", photosSettingsSteps(33))
        assertEquals("In Settings, tap Permissions, then Storage (or Files and media), and choose Allow.", photosSettingsSteps(32))
    }

    @Test
    fun theDisclosureNamesBackgroundAccessAndTheLimitedOutcomeOffersMore() {
        assertTrue(PhotosSetupCopy.disclosure!!.contains("including while the app is closed"))
        assertNotNull(PhotosSetupCopy.limitedBody)
        assertEquals("Add more photos", PhotosSetupCopy.limitedActionLabel)
        assertEquals(listOf("The photos themselves"), PhotosSetupCopy.ledger!!.stays)
    }

    @Test
    fun smallCopiesAreNamedOnlyWhereImageUnderstandingIsOn() {
        val smallCopy = "A small copy of each photo"
        assertEquals(PhotosSetupCopy, photosSetupCopy(imageUnderstanding = false))
        // The choice made on this phone is kept while Image Understanding is off, and nothing is said of it.
        for (copiesOn in listOf(false, true)) assertEquals(PhotosSetupCopy, photosWhatsSent(imageUnderstanding = false, copiesOn = copiesOn))
        assertTrue(PhotosSetupCopy.disclosure!!.endsWith("The images stay on this phone."))

        val off = photosWhatsSent(imageUnderstanding = true, copiesOn = false)
        assertEquals(photosSetupCopy(imageUnderstanding = true), off)
        assertTrue(off.disclosure!!.contains("sent only if you turn on"))
        assertEquals(listOf("The original photos"), off.ledger!!.stays)
        assertFalse(smallCopy in off.ledger!!.sent)

        val on = photosWhatsSent(imageUnderstanding = true, copiesOn = true)
        assertTrue(on.disclosure!!.contains("are sent while"))
        assertEquals(smallCopy, on.ledger!!.sent.last())
    }
}
