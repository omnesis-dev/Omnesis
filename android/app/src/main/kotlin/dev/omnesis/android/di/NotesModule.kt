// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.di

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import dev.omnesis.android.notes.NotesGateway
import dev.omnesis.android.notes.NotesRepository
import dev.omnesis.android.notes.PendingNotesDrainScheduler
import dev.omnesis.android.notes.PendingNotesStore
import dev.omnesis.android.notes.VoiceNoteFiles
import java.io.File
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.gatewayCaptureOwnerKey
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object NotesModule {

    /**
     * The repository outlives any gateway session, so it resolves the current
     * session's `/notes` client lazily per call — after an unpair it sees null
     * and queues; after a re-pair it sees the fresh client.
     */
    @Provides
    @Singleton
    fun provideNotesRepository(
        @ApplicationContext context: Context,
        session: SessionManager,
        audioFiles: VoiceNoteFiles,
    ): NotesRepository = NotesRepository(
        store = PendingNotesStore(context),
        gateway = {
            session.session?.let { captured ->
                NotesGateway(captured.notes, captured.pairing.deviceId,
                    gatewayCaptureOwnerKey(captured.pairing.url, captured.pairing.deviceId),
                    isCurrent = { session.session === captured && session.current() != null })
            }
        },
        audioFiles = audioFiles,
        requestBackgroundDrain = { PendingNotesDrainScheduler.schedule(context) },
    )

    /** Dictation audio, in no-backup storage: the person's voice never goes to a cloud backup. */
    @Provides
    @Singleton
    fun provideVoiceNoteFiles(@ApplicationContext context: Context): VoiceNoteFiles =
        VoiceNoteFiles(File(context.noBackupFilesDir, "voice-notes"))
}
