// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import dev.omnesis.android.testing.forgetSharedFolders
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ShareSourceCodeTest {
    @Before fun setUp() = forgetSharedFolders()

    @Test fun a_sign_in_code_is_shared_from_its_own_folder_and_replaces_the_last_one() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val shared = File(activity.cacheDir, "shared")
        val another = shared.resolve("another.txt").apply {
            parentFile?.mkdirs()
            writeText("kept")
        }
        val earlier = shared.resolve("sign-in/earlier.png").apply {
            parentFile?.mkdirs()
            writeText("cleared")
        }

        activity.shareImage(Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888), "Share code")

        val chooser = shadowOf(activity).nextStartedActivity
        val send = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!
        assertEquals(
            Uri.parse("content://${activity.packageName}.shared/shared/sign-in/sign-in-code.png"),
            send.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java),
        )
        assertTrue(send.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
        assertTrue(shared.resolve("sign-in/sign-in-code.png").length() > 0)
        assertFalse(earlier.exists())
        assertEquals("kept", another.readText())
    }
}
