// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.di

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import dev.omnesis.android.feature.recording.ChunkSpeechScanner
import dev.omnesis.android.feature.recording.MediaRecordingOutput
import dev.omnesis.android.feature.recording.MediaVoiceClipRecorder
import dev.omnesis.android.feature.recording.RecordingAudioOutput
import dev.omnesis.android.feature.recording.RecordingAvailabilityMemory
import dev.omnesis.android.feature.recording.RecordingController
import dev.omnesis.android.feature.recording.RecordingFiles
import dev.omnesis.android.feature.recording.RecordingOutbox
import dev.omnesis.android.feature.recording.RecordingSettings
import dev.omnesis.android.feature.recording.RecordingSessionProvider
import dev.omnesis.android.feature.recording.RecordingUploadScheduler
import dev.omnesis.android.feature.recording.SileroSpeechDetector
import dev.omnesis.android.feature.recording.SqliteRecordingOutbox
import dev.omnesis.android.feature.recording.VoiceClipRecorder
import java.io.File
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object RecordingModule {
    @Provides
    @Singleton
    fun provideRecordingOutbox(@ApplicationContext context: Context): RecordingOutbox =
        SqliteRecordingOutbox(context)

    @Provides
    @Singleton
    fun provideRecordingFiles(@ApplicationContext context: Context): RecordingFiles =
        RecordingFiles(File(context.noBackupFilesDir, "recordings"))

    @Provides
    @Singleton
    fun provideRecordingSettings(@ApplicationContext context: Context): RecordingSettings =
        RecordingSettings(context.getSharedPreferences(RecordingSettings.PREFS_NAME, Context.MODE_PRIVATE))

    @Provides
    @Singleton
    fun provideRecordingAvailabilityMemory(@ApplicationContext context: Context): RecordingAvailabilityMemory =
        RecordingAvailabilityMemory(
            context.getSharedPreferences(RecordingAvailabilityMemory.PREFS_NAME, Context.MODE_PRIVATE),
        )

    @Provides
    fun provideRecordingAudioOutput(@ApplicationContext context: Context): RecordingAudioOutput = MediaRecordingOutput(context)

    @Provides
    fun provideVoiceClipRecorder(@ApplicationContext context: Context): VoiceClipRecorder = MediaVoiceClipRecorder(context)

    @Provides
    @Singleton
    fun provideRecordingController(
        @ApplicationContext context: Context,
        outbox: RecordingOutbox,
        files: RecordingFiles,
        settings: RecordingSettings,
        sessions: RecordingSessionProvider,
    ): RecordingController {
        val detector = SileroSpeechDetector { context.assets.open(SileroSpeechDetector.MODEL_ASSET).use { it.readBytes() } }
        return RecordingController(
            outbox = outbox,
            files = files,
            onWorkQueued = { RecordingUploadScheduler.enqueue(context, settings.wifiOnly) },
            speechCheck = ChunkSpeechScanner(detector)::scan,
            ownerKey = { sessions.gateway()?.takeIf { it.isCurrent() }?.ownerKey },
        )
    }
}
