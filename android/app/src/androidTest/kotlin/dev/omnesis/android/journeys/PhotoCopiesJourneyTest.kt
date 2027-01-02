// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.ConnectivityManager
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isOff
import androidx.compose.ui.test.isOn
import androidx.exifinterface.media.ExifInterface
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.LargeTest
import androidx.test.platform.app.InstrumentationRegistry
import java.io.IOException
import kotlin.math.abs
import kotlin.math.max
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * "Find photos by what they show", from Android's photo library to the gateway:
 * the small copies the gateway ends up with, and when they go. Whether a model
 * then finds them is the gateway's own business, and it runs none here.
 */
@RunWith(AndroidJUnit4::class)
@LargeTest
class PhotoCopiesJourneyTest : JourneyTest() {
    private val photos = PhonePhotos(device)

    @Before
    fun turnImageUnderstandingOn() = gateway.setImageUnderstanding(true)

    @After
    fun leaveThePhoneAndTheGatewayAsTheyWere() {
        gateway.setImageUnderstanding(false)
        setWifi(true)
        photos.deleteAll()
    }

    /**
     * On mobile data, turn Photos on in phone setup → allow every photo in Android's own dialog
     * → turn small copies on → the photos already there wait for Wi-Fi. On Wi-Fi the gateway gets
     * an upright, small, metadata-free copy of each. Then a photo taken and one deleted while the
     * app is open, and at last the copies are deleted for good.
     */
    @Test
    fun smallCopiesFollowTheLibrary() {
        val small = photos.add("small.jpg", photos.jpeg(640, 480))
        val turnedBytes = photos.turnedJpegWithLocation(1200, 1600)
        assertNotNull("the test's own picture carries no location", ExifInterface(turnedBytes.inputStream()).latLong)
        val turned = photos.add("turned.jpg", turnedBytes)
        val heic = photos.add("turned.heic", photos.turnedHeic())

        setWifi(false)
        launchAtPhoneSetup()
        addPhotosInPhoneSetup()
        openPhotosSettings()
        tapNode(hasTestTag(COPIES) and isOff())
        waitFor(hasText("on Wi-Fi", substring = true), "the page never said the photos wait for Wi-Fi")
        // The gateway still holds the photos of earlier journeys and of a retry, copies included: check this run's own.
        val older = listOf(small, turned, heic)
        waitForGateway("the photos did not reach the gateway") { it.keys.containsAll(older) }
        val onMobileData = gateway.photoDocuments()
        assertFalse("a copy of an older photo was sent on mobile data", older.any { onMobileData[it]?.hasCopy == true })

        setWifi(true)
        waitForGateway("the gateway never got a copy of every photo", BACKGROUND_TIMEOUT_MS) { documents ->
            older.all { documents[it]?.hasCopy == true }
        }
        assertCopy(small, 640, 480)
        assertCopy(turned, 576, 768)
        assertCopy(heic, 576, 768)

        // Each pass covers one stretch of the library; after two more, every pass looks only for new photos.
        device.pressBack()
        repeat(2) { syncPhotos() }
        letTheDailyLibraryCheckRun()
        val taken = photos.add("taken-later.jpg", photos.jpeg(1600, 1200))
        photos.delete(small)
        waitForGateway("a photo taken while the app is open got no copy", BACKGROUND_TIMEOUT_MS) { it[taken]?.hasCopy == true }
        assertCopy(taken, 768, 576)
        waitForGateway("a deleted photo is still on the gateway", BACKGROUND_TIMEOUT_MS) {
            gateway.sweepAbsentDocuments()
            small !in it
        }
        val left = gateway.photoDocuments()
        assertTrue("other photos lost their copies: $left", listOf(turned, heic, taken).all { left[it]?.hasCopy == true })

        openPhotosSettings()
        tapNode(hasTestTag(COPIES) and isOn())
        tapNode(hasText("Delete copies"))
        val remaining = listOf(turned, heic, taken)
        waitForGateway("the copies are still on the gateway") { documents -> remaining.none { documents[it]?.hasCopy == true } }
        device.pressBack()
        syncPhotos()
        // Long enough for a copy that should not be sent to arrive.
        Thread.sleep(5_000)
        val kept = gateway.photoDocuments()
        assertTrue("the photos' documents went with their copies", kept.keys.containsAll(remaining))
        assertFalse("a copy was sent with the setting off", remaining.any { kept[it]?.hasCopy == true })
    }

    private fun openPhotosSettings() = tapNode(hasContentDescription("Manage Photos"))

    /** The app tells the gateway which photos still exist once a day: make that day be over. */
    private fun letTheDailyLibraryCheckRun() {
        InstrumentationRegistry.getInstrumentation().targetContext
            .getSharedPreferences("omnesis.photos", Context.MODE_PRIVATE)
            .edit().remove("omnesis.photos.lastReconcileAt").commit()
    }

    /** Off leaves the phone on mobile data, which counts as metered; on joins the network every emulator offers. */
    private fun setWifi(enabled: Boolean) {
        val connectivity = InstrumentationRegistry.getInstrumentation().targetContext.getSystemService(ConnectivityManager::class.java)
        device.executeShellCommand("svc wifi ${if (enabled) "enable" else "disable"}")
        val deadline = System.currentTimeMillis() + PAIRING_TIMEOUT_MS
        while (connectivity.activeNetwork == null || connectivity.isActiveNetworkMetered == enabled) {
            check(System.currentTimeMillis() < deadline) { "Wi-Fi did not turn ${if (enabled) "on" else "off"}" }
            // Not every image has the network saved, and it can be joined only once Wi-Fi is up and has seen it.
            if (enabled) device.executeShellCommand("cmd wifi connect-network AndroidWifi open")
            Thread.sleep(2_000)
        }
    }

    /**
     * Polls the gateway until [condition] holds. Right after Wi-Fi comes back the emulator can
     * drop a connection to the host, so a request that fails to connect is one more "not yet".
     */
    private fun waitForGateway(
        failure: String,
        timeoutMs: Long = PAIRING_TIMEOUT_MS,
        condition: (Map<String, JourneyGateway.PhotoDocument>) -> Boolean,
    ) {
        var documents = emptyMap<String, JourneyGateway.PhotoDocument>()
        var unreachable: IOException? = null
        waitUntil(timeoutMs, { "$failure: $documents${unreachable?.let { " (last request: $it)" }.orEmpty()}" }) {
            Thread.sleep(500)
            try {
                documents = gateway.photoDocuments()
                unreachable = null
            } catch (error: IOException) {
                unreachable = error
                return@waitUntil false
            }
            condition(documents)
        }
    }

    /** The copy of the photo with this MediaStore id is this size, the right way up, and says nothing but its pixels. */
    private fun assertCopy(id: String, width: Int, height: Int) {
        val bytes = gateway.photoCopy(gateway.photoDocuments().getValue(id))
        val picture = checkNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size)) { "the copy does not decode" }
        assertEquals("size", width to height, picture.width to picture.height)
        val corners = listOf(1 to 1, 3 to 1, 3 to 3, 1 to 3).map { (x, y) -> picture.getPixel(width * x / 4, height * y / 4) }
        PhonePhotos.CORNERS.zip(corners).forEachIndexed { corner, (expected, actual) ->
            assertTrue("corner $corner is ${hex(actual)}, not ${hex(expected)}", distance(expected, actual) < 40)
        }

        val exif = ExifInterface(bytes.inputStream())
        assertNull("the copy carries a location", exif.latLong)
        assertNull("the copy names the camera", exif.getAttribute(ExifInterface.TAG_MAKE))
        val raw = String(bytes, Charsets.ISO_8859_1)
        assertFalse("the copy carries EXIF", "Exif\u0000" in raw)
        assertFalse("the copy carries XMP", "ns.adobe.com/xap" in raw)
    }

    private fun distance(a: Int, b: Int): Int =
        max(abs(Color.red(a) - Color.red(b)), max(abs(Color.green(a) - Color.green(b)), abs(Color.blue(a) - Color.blue(b))))

    private fun hex(color: Int) = "#%06x".format(color and 0xffffff)

    private companion object {
        const val COPIES = "photos.copies"

        // Android starts the work that a network or library change asks for when it suits it.
        const val BACKGROUND_TIMEOUT_MS = 240_000L
    }
}
