// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.StepUpConfirm
import dev.omnesis.android.transport.tls.PinnedOkHttp
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import okhttp3.OkHttpClient
import org.junit.Assume.assumeTrue
import java.io.File

/**
 * The gateway `scripts/run-android-e2e.sh` booted, reached as the phone it paired, and what
 * `native-live-fixture.ts` made on it. Without that script every case self-skips.
 */
internal class LiveGateway private constructor(private val config: Config) {

    @Serializable
    private data class Config(
        val gatewayURL: String,
        val apiToken: String,
        val deviceId: String,
        val tlsFingerprint: String? = null,
        val fixture: Fixture,
    )

    @Serializable
    data class Fixture(
        val receiverOrigin: String,
        val hostIssuer: String,
        val studyDeviceId: String,
        val hallDeviceId: String,
        val albumSourceId: String,
        val scansSourceId: String,
        val keeperConnectionId: String,
        val spareConnectionId: String,
        val leavingConnectionId: String,
        val watchId: String,
        val spareWatchId: String,
        val recordingId: String,
        val spareRecordingId: String,
        val conversationId: String,
    )

    val url: String get() = config.gatewayURL
    val token: String get() = config.apiToken
    val deviceId: String get() = config.deviceId
    val fixture: Fixture get() = config.fixture
    val client: OkHttpClient = PinnedOkHttp.build(config.tlsFingerprint)
    val http = GatewayHttp(client, url, token)

    companion object {
        private const val CONFIG_PATH = "/tmp/omnesis-android-e2e-config.json"

        fun open(): LiveGateway {
            assumeTrue(
                "live-gateway E2E not enabled — run via scripts/run-android-e2e.sh",
                System.getProperty("omnesis.android.e2e") == "1",
            )
            val file = File(CONFIG_PATH)
            assumeTrue("no live-gateway config at $CONFIG_PATH", file.exists())
            return LiveGateway(OmnesisJson.decodeFromString(file.readText()))
        }
    }
}

/** This gateway has no confirmed passkey, so nothing may ask for one. */
internal val noPasskey: StepUpConfirm = { page, _ -> throw AssertionError("the gateway asked for a passkey at $page") }

/** What [block] throws, which has to be a [T]. */
internal inline fun <reified T : Throwable> failure(crossinline block: suspend () -> Unit): T {
    val thrown = runBlocking { runCatching { block() }.exceptionOrNull() }
    return thrown as? T ?: throw AssertionError("expected ${T::class.simpleName}, got $thrown", thrown)
}

/** Reads until [ready] holds, for what the gateway does after it has answered. */
internal suspend fun <T> eventually(what: String, read: suspend () -> T, ready: (T) -> Boolean): T {
    repeat(120) {
        val value = read()
        if (ready(value)) return value
        delay(250)
    }
    throw AssertionError("timed out waiting for $what; the last answer was ${read()}")
}

/** Removes a source and waits for its data to go: until then the gateway refuses to add it again. */
internal suspend fun AdminClient.removeSourceCompletely(sourceId: String) {
    removeSource(sourceId)
    eventually("$sourceId to be removed", { sourceInventory() }) { inventory ->
        inventory.pendingRemovals.none { it.id == sourceId }
    }
}
