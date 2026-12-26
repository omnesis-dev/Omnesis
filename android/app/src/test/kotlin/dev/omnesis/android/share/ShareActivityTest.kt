// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.Intent
import android.os.Looper
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ApplicationProvider
import dagger.hilt.EntryPoints
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.transport.dto.ShareNote
import dev.omnesis.android.ui.home.HomeScaffoldHarnessEntryPoint
import dev.omnesis.android.ui.home.MockGateway
import dev.omnesis.android.ui.home.initializeHiltWorkManager
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Real exported Activity and Hilt graph, paired to the pinned loopback fixture. */
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, sdk = [34])
class ShareActivityTest {
    @get:Rule val hilt = HiltAndroidRule(this)
    private val context get() = ApplicationProvider.getApplicationContext<HiltTestApplication>()
    private val graph get() = EntryPoints.get(context, HomeScaffoldHarnessEntryPoint::class.java)
    private val gateway = MockGateway(UUID.randomUUID().toString())

    @After fun close() {
        graph.sessionManager().beginRepair()
        gateway.close()
    }

    private fun await(ready: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000L
        while (!ready() && System.nanoTime() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        assertTrue("Share state did not settle", ready())
    }

    @Test fun incomingShareRequiresUserSaveAndDrainsWithThePairedClient() {
        initializeHiltWorkManager()
        val sent = CopyOnWriteArrayList<ShareNote>()
        gateway.extraRoutes = { request ->
            if (request.path == "/notes/share") {
                val body = request.body.readUtf8().substringAfter("\r\n\r\n").substringBefore("\r\n")
                val note = OmnesisJson.decodeFromString<ShareNote>(body)
                sent.add(note)
                MockResponse().setResponseCode(202).setBody("""{"id":"${note.id}","status":"pending"}""")
            } else null
        }
        runBlocking {
            graph.sessionManager().pairFromQr(
                """{"v":4,"gatewayUrl":"${gateway.url.trimEnd('/')}","pairingCode":"ABCD-EFGH","tls":{"mode":"pinned-leaf","fingerprint":"${gateway.fingerprint}"}}""",
            )
        }
        val intent = Intent(context, ShareActivity::class.java).setAction(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, "https://example.com/book")
        val activity = Robolectric.buildActivity(ShareActivity::class.java, intent).create()
        val vm = ViewModelProvider(activity.get())[ShareViewModel::class.java]
        await { !vm.state.value.loading }
        assertTrue(vm.state.value.valid)
        assertTrue(sent.isEmpty())
        val queue = EntryPoints.get(context, ShareUploadWorker.Deps::class.java).sharedNotes().outbox
        vm.edit(vm.state.value.copy(note = "Read the appendix"))
        val link = vm.state.value.items.single().payload as ShareItem.Link
        vm.edit(vm.state.value.replace(0, DraftItem(link.copy(enrich = LinkDepth.OFF), pickedDepth = true)))
        vm.save()
        vm.save()
        await { vm.state.value.saved }
        // Only the chosen domain remembers this choice, including after process death.
        val options = SharePreferences(context).settings.value
        assertEquals(LinkDepth.OFF, options.forLink(link.copy(url = "https://EXAMPLE.com/other")))
        assertEquals(LinkDepth.FULL, options.forLink(link.copy(url = "https://other.example.com/one")))
        assertEquals(LinkDepth.FULL, options.initial)
        val row = queue.waiting.value.single()
        runBlocking { assertFalse(queue.deliver(row.id)) }
        assertTrue(queue.waiting.value.isEmpty())
        assertEquals("Read the appendix", sent.single().text)
        assertEquals(LinkDepth.OFF, (sent.single().items.single() as ShareItem.Link).enrich)
        activity.destroy()
    }

    @Test fun unpairedShareDoesNotEvenStagePrivateText() {
        initializeHiltWorkManager()
        val intent = Intent(context, ShareActivity::class.java).setAction(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, "Example")
        val activity = Robolectric.buildActivity(ShareActivity::class.java, intent).create()
        val vm = ViewModelProvider(activity.get())[ShareViewModel::class.java]
        assertFalse(vm.state.value.valid)
        assertTrue(vm.state.value.items.isEmpty())
        assertNotNull(vm.state.value.error)
        activity.destroy()
    }
}
