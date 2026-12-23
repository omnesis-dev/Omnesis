// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import dev.omnesis.android.testing.forgetSharedFolders
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class DebugExportTest {
    @Before fun setUp() = forgetSharedFolders()

    @Test
    fun anExportReplacesTheLastOneAndLeavesWhatOtherScreensShare() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val shared = File(context.cacheDir, "shared").apply { mkdirs() }
        val certificate = File(shared, "certificate.pem").apply { writeText("certificate") }

        exportFile(context, "first.csv", "a")
        val uri = exportFile(context, "second.json", "[]")

        assertEquals("${context.packageName}.shared", uri.authority)
        assertEquals("[]", context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() })
        assertFalse(File(shared, "debug-exports/first.csv").exists())
        assertTrue(certificate.exists())
    }
}
