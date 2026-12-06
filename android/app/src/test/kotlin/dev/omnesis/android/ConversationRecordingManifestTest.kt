// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android

import android.Manifest
import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import androidx.test.core.app.ApplicationProvider
import dev.omnesis.android.feature.recording.RecordingForegroundService
import dev.omnesis.android.feature.recording.RecordingStartActivity
import dev.omnesis.android.feature.recording.RecordingTileService
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Run for both app flavors: assert the artifact's manifest, not a source XML template. */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class ConversationRecordingManifestTest {
    private val context get() = ApplicationProvider.getApplicationContext<Application>()

    @Test fun recording_components_and_foreground_permission_follow_the_edition() {
        val enabled = BuildConfig.FLAVOR == "full"
        assertEquals(enabled, BuildConfig.CONVERSATION_RECORDING_ENABLED)
        val pm = context.packageManager
        val permissions = pm.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
            .requestedPermissions.orEmpty().toSet()
        assertEquals(enabled, "android.permission.FOREGROUND_SERVICE_MICROPHONE" in permissions)
        for (service in listOf(RecordingForegroundService::class.java, RecordingTileService::class.java)) {
            val declared = runCatching {
                pm.getServiceInfo(ComponentName(context, service), PackageManager.MATCH_DISABLED_COMPONENTS)
            }.isSuccess
            assertEquals(service.simpleName, enabled, declared)
        }
        val start = runCatching {
            pm.getActivityInfo(ComponentName(context, RecordingStartActivity::class.java), PackageManager.MATCH_DISABLED_COMPONENTS)
        }.isSuccess
        assertEquals(enabled, start)
    }

    @Test fun ordinary_voice_capture_keeps_its_permission_and_entry_point() {
        val pm = context.packageManager
        val permissions = pm.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty()
        assertTrue(Manifest.permission.RECORD_AUDIO in permissions)
        val voice = Intent("dev.omnesis.android.action.VOICE_INPUT").setPackage(context.packageName)
        assertEquals(ComponentName(context, MainActivity::class.java), voice.resolveActivity(pm))
        assertFalse(permissions.isEmpty())
    }
}
