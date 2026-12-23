// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.os.Looper
import androidx.lifecycle.SavedStateHandle
import androidx.test.core.app.ApplicationProvider
import dagger.hilt.EntryPoints
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.WatchHookDestination
import dev.omnesis.android.ui.home.HomeScaffoldHarnessEntryPoint
import dev.omnesis.android.ui.home.MockGateway
import dev.omnesis.android.ui.home.initializeHiltWorkManager
import dev.omnesis.android.ui.privacy.PrivacySubscriptionResolutionBus
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The owner's actions on one watch, against a paired session and a local TLS gateway. */
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, sdk = [34])
class WatchManageViewModelTest {
    @get:Rule val hilt = HiltAndroidRule(this)
    private val graph
        get() = EntryPoints.get(
            ApplicationProvider.getApplicationContext<HiltTestApplication>(),
            HomeScaffoldHarnessEntryPoint::class.java,
        )
    private val gateway = MockGateway()

    /** What the gateway answers each "METHOD path" of this watch; anything else is a 404. */
    private val answers = mutableMapOf<String, MockResponse>()

    @Before fun pair() {
        initializeHiltWorkManager()
        gateway.extraRoutes = { request -> answers["${request.method} ${request.path?.substringBefore('?')}"] }
    }

    @After fun close() {
        graph.sessionManager().beginRepair()
        gateway.close()
    }

    private fun json(body: String, status: Int = 200) = MockResponse().setResponseCode(status).setBody(body)

    private fun viewModel(): WatchManageViewModel = runBlocking {
        graph.sessionManager().pairFromQr(payload())
        WatchManageViewModel(
            SavedStateHandle(mapOf("watchId" to "w1")),
            graph.sessionManager(),
            PrivacySubscriptionResolutionBus(),
            StepUpBrowser { error("no page was asked for") },
        )
    }

    private fun payload() = """{"v":4,"gatewayUrl":"${gateway.url.trimEnd('/')}","pairingCode":"ABCD-EFGH",""" +
        """"tls":{"mode":"pinned-leaf-strict","fingerprint":"${gateway.fingerprint}"}}"""

    private fun await(condition: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000
        while (!condition()) {
            check(System.nanoTime() < deadline) { "timed out" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
    }

    private fun WatchManageViewModel.settle() = await { ui.value.busy == null && ui.value.result != null }

    @Test fun `a refusal keeps the gateway's words and the secret stays until it is closed`() {
        answers["PUT /admin/watch/watches/w1/hook"] =
            json("""{"hook":{"id":"h","format":"signed","host":"hooks.example.com"},"secret":"whsec_example"}""")
        answers["POST /admin/watch/watches/w1/pause"] =
            json("""{"error":"Omnesis already stopped this watch.","code":"CONFLICT"}""", 409)
        val vm = viewModel()
        vm.editHook(true)
        vm.saveHook(WatchHookDestination.Signed("https://hooks.example.com"))
        vm.settle()
        assertEquals("whsec_example", vm.ui.value.secret)
        assertFalse(vm.ui.value.editingHook)
        vm.setPaused(true)
        await { (vm.ui.value.result as? WatchActionResult.Failed)?.action == WatchAction.PAUSE }
        val error = (vm.ui.value.result as WatchActionResult.Failed).error as GatewayException.ServerError
        assertEquals("Omnesis already stopped this watch.", error.body)
        assertEquals("whsec_example", vm.ui.value.secret)
        vm.forgetSecret()
        await { vm.ui.value.secret == null }
    }

    @Test fun `a watch already gone is removed, and one still listed is not`() {
        answers["GET /admin/watch/watches"] = json("""{"watches":[{"id":"w1","name":"n","status":"active"}]}""")
        val vm = viewModel()
        vm.remove()
        vm.settle()
        assertTrue((vm.ui.value.result as WatchActionResult.Failed).error is GatewayException.NotFound)
        assertFalse(vm.ui.value.removed)
        answers["GET /admin/watch/watches"] = json("""{"watches":[]}""")
        vm.remove()
        await { vm.ui.value.removed }
    }

    @Test fun `a watch without a hook of its own is not a failure`() {
        val vm = viewModel()
        vm.loadHook()
        await { "GET /admin/watch/watches/w1/hook" in gateway.requests }
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(vm.ui.value.hook)
        assertNull(vm.ui.value.hookError)
        assertFalse("nothing is offered before the gateway says so", vm.ui.value.canPause || vm.ui.value.canEditHook)
    }
}
