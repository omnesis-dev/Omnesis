// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.di

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dev.omnesis.android.BuildConfig
import dev.omnesis.android.feature.recording.OutboxChunk
import dev.omnesis.android.feature.recording.OutboxSession
import dev.omnesis.android.feature.recording.RecordingLibraryAccess
import dev.omnesis.android.feature.recording.RecordingLibraryProvider
import dev.omnesis.android.feature.recording.RecordingSessionProvider
import dev.omnesis.android.feature.recording.RecordingsGateway
import dev.omnesis.android.feature.recording.recordingOwnerKey
import dev.omnesis.android.feature.recording.ui.RecordingAvailability
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.client.GatewayClient
import dev.omnesis.android.transport.client.RecordingsClient
import dev.omnesis.android.transport.client.SearchClient
import dev.omnesis.android.transport.dto.FinishRecordingBody
import dev.omnesis.android.transport.dto.NewParticipant
import dev.omnesis.android.transport.dto.PersonSummary
import dev.omnesis.android.transport.dto.RecordingChunkMetadata
import dev.omnesis.android.transport.dto.RecordingParticipantDto
import dev.omnesis.android.transport.dto.RecordingSpeakerDto
import dev.omnesis.android.transport.dto.RecordingSpeakersResponse
import dev.omnesis.android.transport.dto.RecordingSummaryDto
import dev.omnesis.android.transport.dto.SpeakerMapping
import dev.omnesis.android.transport.dto.StartRecordingBody
import kotlinx.coroutines.flow.StateFlow

/**
 * [RecordingsGateway] over the session's [RecordingsClient], with [GatewayClient] for the
 * capability check and [SearchClient] for choosing who a speaker is.
 */
class ClientRecordingsGateway(
    private val client: RecordingsClient,
    private val gateway: GatewayClient,
    private val search: SearchClient,
    private val deviceId: String?,
    override val ownerKey: String?,
    private val currentSession: () -> Boolean,
) : RecordingsGateway {
    override fun isCurrent(): Boolean = currentSession()
    override suspend fun accepting(): Boolean = gateway.status().let { it.experimental && it.recordings }

    override suspend fun start(session: OutboxSession) {
        client.start(
            StartRecordingBody(
                id = session.id,
                title = session.title,
                startedAt = session.startedAt,
                startedTimeZoneId = session.startedTimeZoneId,
                startedUtcOffsetSeconds = session.startedUtcOffsetSeconds,
                language = session.language,
                deviceId = deviceId,
            ),
        )
    }

    override suspend fun putChunk(chunk: OutboxChunk) {
        client.putChunk(
            id = chunk.sessionId,
            seq = chunk.seq,
            metadata = RecordingChunkMetadata(
                startedAt = chunk.startedAt,
                durationMs = chunk.durationMs,
                silent = chunk.silent.takeIf { it },
                interrupted = chunk.interrupted.takeIf { it },
            ),
            audio = if (chunk.silent) null else chunk.file,
            audioMimeType = chunk.mimeType,
        )
    }

    override suspend fun finish(sessionId: String, chunkCount: Int, endedAt: String) {
        client.finish(sessionId, FinishRecordingBody(chunkCount, endedAt))
    }

    override suspend fun delete(sessionId: String) = client.delete(sessionId)

    override suspend fun recent(limit: Int): List<RecordingSummaryDto> = client.list(limit)

    override suspend fun speakers(sessionId: String): RecordingSpeakersResponse = client.speakers(sessionId)

    override suspend fun setSpeaker(sessionId: String, speaker: Int, mapping: SpeakerMapping): List<RecordingSpeakerDto> =
        client.setSpeaker(sessionId, speaker, mapping)

    override suspend fun addParticipant(sessionId: String, participant: NewParticipant): List<RecordingParticipantDto> =
        client.addParticipant(sessionId, participant)

    override suspend fun removeParticipant(sessionId: String, key: String): List<RecordingParticipantDto> =
        client.removeParticipant(sessionId, key)

    override suspend fun searchPeople(query: String, limit: Int): List<PersonSummary> =
        search.people(query.ifBlank { null }, limit)
}

@Module
@InstallIn(SingletonComponent::class)
object RecordingSessionModule {
    /**
     * The recording feature's way to the live session. Through [SessionManager],
     * a WorkManager cold start rebuilds the session from the persisted pairing;
     * an unpaired app yields null and the upload waits.
     */
    @Provides
    fun provideRecordingSessionProvider(sessionManager: SessionManager): RecordingSessionProvider =
        RecordingSessionProvider {
            if (!BuildConfig.CONVERSATION_RECORDING_ENABLED) return@RecordingSessionProvider null
            sessionManager.session?.let { session ->
                ClientRecordingsGateway(session.recordings, session.gateway, session.search, session.pairing.deviceId,
                    recordingOwnerKey(session.pairing.url, session.pairing.deviceId),
                    currentSession = { sessionManager.session === session && sessionManager.current() != null })
            }
        }

    /** The recordings the paired gateway keeps; null while unpaired and in an edition without recording. */
    @Provides
    fun provideRecordingLibraryProvider(
        sessionManager: SessionManager,
        stepUpBrowser: StepUpBrowser,
    ): RecordingLibraryProvider = RecordingLibraryProvider {
        if (!BuildConfig.CONVERSATION_RECORDING_ENABLED) return@RecordingLibraryProvider null
        sessionManager.session?.let { session ->
            RecordingLibraryAccess(
                library = session.recordings,
                deviceId = session.pairing.deviceId,
                pairing = "${session.pairing.url} ${session.pairing.deviceId}",
                confirm = stepUpBrowser::confirm,
            )
        }
    }

    @Provides
    fun provideRecordingAvailability(sessionManager: SessionManager): RecordingAvailability =
        object : RecordingAvailability {
            override val state: StateFlow<RecordingAvailability.Availability> = sessionManager.recordingAvailability
        }
}
