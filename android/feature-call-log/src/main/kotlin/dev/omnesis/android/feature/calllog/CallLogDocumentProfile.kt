// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.calllog

import android.util.Log
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.GatewayFailureKind
import dev.omnesis.android.transport.classifyGatewayFailure
import dev.omnesis.android.transport.dto.DocumentEventProfile
import dev.omnesis.android.transport.dto.DocumentItemFlags
import dev.omnesis.android.transport.dto.DocumentItemsProfile
import dev.omnesis.android.transport.dto.DocumentMetadataFieldSpec
import dev.omnesis.android.transport.dto.SourceDocumentProfileEntry
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * What a call-log day document can be asked about, as the gateway's watch
 * compiler reads it: one document per calendar day, every caller and the
 * owner a participant, and each call an item — the owner's when they placed
 * it, the peer's when they received it. It claims what
 * [CallLogNormalizer.buildDayDocument] writes and nothing else, in the same
 * words the Apple call log uses for the same things.
 */
object CallLogDocumentProfile {
    /**
     * The version of the day document this profile describes. Any value above
     * zero tells the gateway the profile comes from a host that declares one.
     */
    const val OUTPUT_REVISION = 1

    val entry = SourceDocumentProfileEntry(
        sourceType = CallLogSource.SOURCE_TYPE,
        outputRevision = OUTPUT_REVISION,
        profile = DocumentEventProfile(
            documentTypes = listOf("call-log"),
            personRoles = listOf("participant"),
            items = DocumentItemsProfile(
                noun = "call",
                authored = true,
                threaded = false,
                flags = listOf(DocumentItemFlags.FROM_SELF),
            ),
            metadataFields = listOf(
                DocumentMetadataFieldSpec(
                    path = "extra.callCount",
                    type = "number",
                    description = "Calls placed or received on the day this document covers.",
                ),
                DocumentMetadataFieldSpec(
                    path = "extra.totalDurationSeconds",
                    type = "number",
                    description = "Seconds spent on connected calls that day; missed calls contribute nothing.",
                ),
            ),
        ),
    )
}

/**
 * Publishes [CallLogDocumentProfile] once per app process, before the first
 * sync pass that can reach the gateway.
 *
 * The profile is a constant of the build, and the gateway stores it durably,
 * so one accepted publication per start is enough to carry a new build's
 * profile. A gateway that answers but will not take it — one that predates
 * the route, or a token without the authority — is not asked again until the
 * next start. A gateway that could not be reached, was busy, or no longer
 * knows the token is asked again on the next pass. Publishing never fails a
 * sync: documents flow with or without it.
 */
class CallLogProfilePublisher(private val log: (String) -> Unit = { Log.i(TAG, it) }) {
    private val lock = Mutex()
    private var settled = false

    suspend fun publish(send: suspend (List<SourceDocumentProfileEntry>) -> Unit) {
        lock.withLock {
            if (settled) return
            try {
                send(listOf(CallLogDocumentProfile.entry))
                settled = true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!refused(e)) return
                settled = true
                log("Gateway did not take the call log document profile (${e.message}); calls sync without it")
            }
        }
    }

    /** Whether the gateway answered and declined, as opposed to not being reached or being busy. */
    private fun refused(cause: Exception): Boolean =
        cause is GatewayException.Forbidden ||
            cause is GatewayException.NotFound ||
            classifyGatewayFailure(cause) == GatewayFailureKind.PERMANENT

    private companion object {
        const val TAG = "Omnesis:calllog"
    }
}
