// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.pairing

import android.content.Context
import android.os.Looper
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import dev.omnesis.android.widgets.TaskWidgetUpdates
import dev.omnesis.android.widgets.TaskWidgetWorker
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.withTimeout
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.test.core.app.ApplicationProvider
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import dagger.hilt.EntryPoints
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dev.omnesis.android.pairing.CloudPairingChallenge
import dev.omnesis.android.ui.home.HomeScaffoldHarnessEntryPoint
import dev.omnesis.android.ui.home.MockGateway
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Before
import dev.omnesis.android.ui.home.initializeHiltWorkManager
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.lang.reflect.Proxy

/** The Hilt constructor and its production callbacks, using an isolated real TLS gateway. */
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, sdk = [34])
class GoogleDefaultCompositionTest {
    @get:Rule val hilt = HiltAndroidRule(this)
    private val application get() = ApplicationProvider.getApplicationContext<HiltTestApplication>()
    private val graph get() = EntryPoints.get(application, HomeScaffoldHarnessEntryPoint::class.java)
    private val gateway = MockGateway()
    private val clientId = "synthetic.apps.googleusercontent.com"

    @Before fun initializeWorkManager() { initializeHiltWorkManager() }

    @After fun close() {
        graph.sessionManager().beginRepair()
        gateway.close()
    }

    @Test fun `public injected constructor stages and confirms QR through its real session getter`() {
        val vm = PairingViewModel(graph.sessionManager())
        vm.pairFromQr(payload())
        assertEquals(PairingViewModel.TrustKind.PinnedLeaf, vm.state.value.pending!!.trustKind)
        assertNull(graph.pairingService().current())
        vm.confirmPending()
        await { graph.pairingService().current() != null }
        val paired = graph.pairingService().current()!!
        assertEquals("device-test", paired.deviceId)
        assertEquals(gateway.url.trimEnd('/'), paired.url.trimEnd('/'))
        assertTrue("POST /devices/pair" in gateway.requests)
    }

    @Test fun `a gateway status disabling Tasks cancels pending widget work through the real scheduler`() = runBlocking {
        val workManager = WorkManager.getInstance(application)
        val pending = OneTimeWorkRequestBuilder<TaskWidgetWorker>()
            .setInitialDelay(1, TimeUnit.HOURS)
            .addTag(TaskWidgetUpdates.TAG)
            .build()
        workManager.enqueue(pending).result.get(5, TimeUnit.SECONDS)
        val manager = graph.sessionManager()
        manager.pairFromQr(payload())
        assertTrue(withTimeout(5_000) { manager.refreshStatus() })
        val state = workManager.getWorkInfoById(pending.id).get(5, TimeUnit.SECONDS)?.state
        assertEquals(WorkInfo.State.CANCELLED, state)
    }

    @Test fun `the production Google sign-in carries the OAuth nonce and client and preserves provider errors`() = runBlocking {
        val challenge = CloudPairingChallenge.create("Synthetic phone")
        assertNotNull(GoogleCredentialToken.createManager(application))
        var providerCalls = 0
        val providerError = IllegalStateException("owned provider cancellation")
        val manager = Proxy.newProxyInstance(CredentialManager::class.java.classLoader,
            arrayOf(CredentialManager::class.java)) { _, method, args ->
            check(method.name == "getCredential")
            val request = args!![1] as GetCredentialRequest
            val option = request.credentialOptions.single() as GetSignInWithGoogleOption
            assertEquals(clientId, option.serverClientId)
            assertEquals(challenge.nonce, option.nonce)
            if (++providerCalls == 2) throw providerError
            val credential = GoogleIdTokenCredential.Builder().setId("synthetic-account")
                .setIdToken("provider-test-token").build()
            GetCredentialResponse(CustomCredential(GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL, credential.data))
        } as CredentialManager
        assertEquals("provider-test-token", GoogleCredentialToken.acquire(application, clientId, challenge.nonce, manager))
        try { GoogleCredentialToken.acquire(application, clientId, challenge.nonce, manager); fail("Provider error was swallowed") }
        catch (actual: IllegalStateException) { assertSame(providerError, actual) }
    }

    @Test fun `live key-paired session refreshes hints without replacing clients and late metadata cannot restore retired authority`() = runBlocking {
        val manager = graph.sessionManager()
        manager.beginForegroundVisit() // unpaired visits cannot create a socket
        val keyPayload = """{"v":4,"gatewayUrl":"${gateway.url.trimEnd('/')}","pairingCode":"ABCD-EFGH","tls":{"mode":"pinned-key-strict","spkiFingerprint":"${gateway.spkiFingerprint}"}}"""
        manager.pairFromQr(keyPayload)
        val active = manager.session!!
        val old = active.pairing
        val clients = active.gateway
        gateway.directCandidatesJson = """{"version":1,"candidates":[{"address":"10.0.0.2","port":9443}]}"""
        active.socket.refreshDirectPath()
        val updated = graph.pairingService().current()!!
        assertEquals(listOf(dev.omnesis.android.transport.routing.DirectGatewayCandidate("10.0.0.2", 9443)), updated.directCandidates)
        assertEquals(old.copy(directCandidates = updated.directCandidates), updated)
        assertSame(active, manager.session)
        assertSame(clients, manager.session!!.gateway)
        assertEquals(updated, (manager.state.value as dev.omnesis.android.session.SessionManager.AppState.Paired).pairing)
        val discovery = gateway.recordedRequests.last { it.path == "/devices/direct-candidates" }
        assertEquals("Bearer token-test", discovery.getHeader("Authorization"))
        manager.beginForegroundVisit()
        manager.beginRepair()
        manager.acceptDirectCandidates(updated)
        assertNull(manager.session)
        assertNull(graph.pairingService().current())
        manager.pairFromQr(payload())
        val replacement = manager.session!!
        manager.acceptDirectCandidates(updated)
        assertSame(replacement, manager.session)
        assertEquals(dev.omnesis.android.pairing.PairingTlsMode.PINNED_LEAF_STRICT, replacement.pairing.tlsMode)
    }

    @Test fun `trusted approval client is available only to an established admin session`() = runBlocking {
        val manager = graph.sessionManager()
        val vm = dev.omnesis.android.ui.devices.DevicesViewModel(manager, dev.omnesis.android.access.PairingPendingRequests())
        assertNull(vm.pairingApprovalClient())
        gateway.pairingScopesJson = "[\"read\"]"
        manager.pairFromQr(payload())
        assertNull(vm.pairingApprovalClient())
        gateway.pairingScopesJson = "[\"read\",\"admin\"]"
        manager.pairFromQr(payload())
        assertSame(manager.session!!.admin, vm.pairingApprovalClient())
    }

    @Test fun `legacy direct preissued credential remains optional and foreground recovery does not re-enroll`() = runBlocking {
        val manager = graph.sessionManager()
        manager.pairFromQr("""{"v":1,"url":"${gateway.url.trimEnd('/')}","token":"legacy-device-token","accountId":"legacy-device","name":"Test gateway"}""")
        val before = graph.pairingService().current()!!
        assertNull(before.pairingGeneration)
        assertEquals(dev.omnesis.android.pairing.PairingTlsMode.LEGACY, before.tlsMode)
        assertNull(manager.session!!.routes.http)
        manager.beginForegroundVisit()
        assertEquals(before, graph.pairingService().current())
        assertFalse(gateway.requests.contains("POST /devices/pair"))
    }

    private fun payload() = """{"v":4,"gatewayUrl":"${gateway.url.trimEnd('/')}","pairingCode":"ABCD-EFGH","tls":{"mode":"pinned-leaf-strict","fingerprint":"${gateway.fingerprint}"}}"""

    private fun await(condition: () -> Boolean) {
        val deadline = System.nanoTime() + 5_000_000_000
        while (!condition() && System.nanoTime() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        assertTrue("Real owned gateway exchange did not finish", condition())
    }
}
