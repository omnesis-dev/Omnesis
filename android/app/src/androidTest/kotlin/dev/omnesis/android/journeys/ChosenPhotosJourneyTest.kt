// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import android.os.Build
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.LargeTest
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiObject2
import java.util.regex.Pattern
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** Which photos reach the gateway when the owner lets the app see only the ones they choose. */
@RunWith(AndroidJUnit4::class)
@LargeTest
@SdkSuppress(minSdkVersion = Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class ChosenPhotosJourneyTest : JourneyTest() {
    private val photos = PhonePhotos(device)
    private val allowEveryPhoto = By.res(Pattern.compile(".*:id/allow(_always)?_radio_button"))

    @After
    fun leaveThePhoneAsItWas() = photos.deleteAll()

    /**
     * Choose only the newest of three photos while turning Photos on → the app says it sees the
     * chosen ones and only that one is indexed. Then, in Android's settings, add the oldest (from
     * Android 15 on), which is indexed although newer ones already were, and at last allow every photo.
     */
    @Test
    fun onlyTheChosenPhotosAreIndexed() {
        val oldest = photos.add("oldest.jpg", photos.jpeg(640, 480))
        val middle = photos.add("middle.jpg", photos.jpeg(640, 480))
        val newest = photos.add("newest.jpg", photos.jpeg(640, 480))

        launchAtPhoneSetup()
        chooseTheNewestInPhoneSetup()
        waitFor(hasText("Selected photos only", substring = true), "Settings never said the app sees only some photos")
        syncUntilIndexed(setOf(newest))
        // Past the first read of the library, a sync looks only for photos added since.
        repeat(2) { syncPhotos() }

        // Android 14's settings page can allow every photo but has nothing to edit the choice with.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            inAndroidsPhotoSettings {
                tapSystem(By.desc(EDIT_CHOICE))
                choose(OLDEST)
            }
            syncUntilIndexed(setOf(newest, oldest))
        }

        inAndroidsPhotoSettings { tapSystem(allowEveryPhoto) }
        syncUntilIndexed(setOf(newest, oldest, middle))
    }

    private fun chooseTheNewestInPhoneSetup() {
        tap("phoneSetup.choose")
        tapNode(hasText("Photos") and isToggleable())
        tapNode(hasText("Set up 1"))
        tapNode(hasText("Agree & continue"))
        tapSystem(By.res(Pattern.compile(".*:id/permission_allow_selected_button")))
        choose(NEWEST)
        waitFor(hasText("Omnesis can read the photos you chose."), "setup never said which photos it can read", PAIRING_TIMEOUT_MS)
        tapNode(hasText("Finish"))
        tapNode(hasText("Start asking"))
        waitForTag("agentComposer")
        tap("menu.toggle")
        tap("menu.settings")
    }

    /** Ticks one more photo in Android's picker, which lists the newest first, and confirms. */
    private fun choose(position: Int) {
        val photo = By.desc(Pattern.compile("Photo taken on .*"))
        waitUntil(PAIRING_TIMEOUT_MS, { "Android's picker never showed the three photos" }) { device.findObjects(photo).size >= 3 }
        device.findObjects(photo).sortedWith(compareBy<UiObject2>({ it.visibleBounds.top }, { it.visibleBounds.left }))[position].click()
        tapSystem(By.res(Pattern.compile(".*:id/button_add")).enabled(true))
    }

    /** From Settings to Android's own page for the app's access to photos, and back once [change] is made. */
    private fun inAndroidsPhotoSettings(change: () -> Unit) {
        tapNode(hasContentDescription("Manage Photos"))
        tapNode(hasText("Choose more photos in Settings"))
        val photosRow = By.text("Photos and videos")
        tapSystemUntil(By.text("Permissions"), photosRow)
        tapSystemUntil(photosRow, allowEveryPhoto)
        change()
        val app = InstrumentationRegistry.getInstrumentation().targetContext.packageName
        waitUntil(STEP_TIMEOUT_MS, { "Back never led from Android's settings to the app" }) {
            (device.currentPackageName == app).also { if (!it) device.pressBack() }
        }
        device.pressBack()
    }

    /** One sync asked for on the Settings page, seen through to its end. */
    private fun syncPhotos() {
        val ready = hasContentDescription("Sync Photos") and isEnabled()
        tapNode(ready)
        waitFor(ready, "the photos never finished syncing", PAIRING_TIMEOUT_MS)
    }

    /** Each sync covers one stretch of the library, so it takes a few; none may bring any other photo. */
    private fun syncUntilIndexed(expected: Set<String>) {
        var indexed = emptySet<String>()
        waitUntil(PAIRING_TIMEOUT_MS, { "indexed $indexed instead of $expected" }) {
            syncPhotos()
            // A failed journey leaves its screenshot in the phone's library, older than these photos.
            indexed = gateway.photoDocuments().keys intersect photos.ids
            indexed.containsAll(expected)
        }
        assertEquals(expected, indexed)
    }

    private fun tapNode(matcher: SemanticsMatcher) {
        waitFor(matcher, "${matcher.description} never appeared")
        val node = compose.onAllNodes(matcher).onFirst()
        // A node outside a scrolling page is already in view.
        runCatching { node.performScrollTo() }
        node.performClick()
    }

    private companion object {
        const val NEWEST = 0
        const val OLDEST = 2
        const val EDIT_CHOICE = "Edit selected photos for this app"
    }
}
