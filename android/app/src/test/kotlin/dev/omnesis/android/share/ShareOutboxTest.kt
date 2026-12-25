// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.transport.dto.ShareNote
import dev.omnesis.android.transport.dto.ShareReceipt
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ShareOutboxTest {
    @get:Rule val temp = TemporaryFolder()
    private var owner: String? = "first"
    private var valid = true
    private val scheduled = mutableListOf<String>()
    private val sent = mutableListOf<ShareNote>()
    private var reply: suspend (ShareNote, Map<Int, File>) -> ShareReceipt = { note, _ -> ShareReceipt(note.id, "pending") }

    private fun outbox() = ShareOutbox(temp.root, {
        owner?.let { key -> Destination(key, "Lab", true, { key == owner && valid }) { note, files ->
            sent.add(note)
            reply(note, files)
        } }
    }, { scheduled.add(it) })

    private suspend fun queue(store: ShareOutbox): String {
        val draft = store.newDraft()
        val file = File(draft, UUID.randomUUID().toString()).apply { writeText("Diagram") }
        File(draft, "removed").writeText("Redaction")
        val items = listOf(
            DraftItem(ShareItem.Link("https://example.com/a", LinkDepth.OFF)),
            DraftItem(ShareItem.Attachment("drawing.txt", "text/plain"), file, file.length()),
        )
        store.save(draft, "first", items, "Reason")
        assertFalse(draft.exists())
        assertFalse(temp.root.walk().any { it.name == "removed" })
        return draft.name
    }

    @Test fun interruptedUploadRecoversTheSameBytesIdAndOptOutAfterRestart() = runTest {
        val first = outbox()
        val id = queue(first)
        reply = { _, _ -> throw GatewayException.Network(IOException()) }
        assertTrue(first.deliver(id))
        val abandoned = first.newDraft()
        val restarted = outbox()
        restarted.recover()
        assertFalse(abandoned.exists())
        assertEquals(listOf(id, id), scheduled)
        reply = { note, files ->
            assertEquals(setOf(1), files.keys)
            assertEquals("Diagram", files.getValue(1).readText())
            assertEquals("Reason", note.text)
            assertEquals(LinkDepth.OFF, (note.items.first() as ShareItem.Link).enrich)
            ShareReceipt(id, "ready")
        }
        assertFalse(restarted.deliver(id))
        assertEquals(sent.first(), sent.last())
        assertTrue(restarted.waiting.value.isEmpty())
        assertFalse(temp.root.walk().any { it.isFile })
        assertFalse(restarted.deliver(id))
        assertEquals(2, sent.size)
    }

    @Test fun queuedBytesAreIndependentOfAnOpenDraftFile() = runTest {
        val store = outbox()
        val draft = store.newDraft()
        val file = File(draft, UUID.randomUUID().toString()).apply { writeText("Original") }
        val item = DraftItem(ShareItem.Attachment("Guide.txt", "text/plain"), file, file.length())
        java.io.RandomAccessFile(file, "rw").use { writer ->
            store.save(draft, "first", listOf(item), "Workshop")
            assertFalse(draft.exists())
            writer.writeBytes("Modified")
        }
        reply = { note, files ->
            assertEquals("Original", files.getValue(0).readText())
            ShareReceipt(note.id, "ready")
        }
        assertFalse(store.deliver(draft.name))
        assertEquals(draft.name, sent.single().id)
        assertTrue(store.waiting.value.isEmpty())
    }

    @Test fun previouslyQueuedUnsupportedBytesAreHeldBeforeUpload() = runTest {
        val store = outbox()
        val id = queue(store)
        val file = temp.root.walk().single { it.isFile && it.name != "manifest" }
        file.writeBytes(byteArrayOf(0, 0, 0, 24, 102, 116, 121, 112))
        val recovered = outbox()
        recovered.recover()
        assertFalse(recovered.deliver(id))
        assertEquals(Hold.REJECTED, recovered.waiting.value.single().hold)
        assertTrue(sent.isEmpty())
    }

    @Test fun anotherPairingCannotAdoptOrAcknowledgeOldItems() = runTest {
        val store = outbox()
        val id = queue(store)
        owner = "second"
        store.recover()
        store.retry(id)
        assertFalse(store.deliver(id))
        assertTrue(sent.isEmpty())
        assertEquals(Hold.OTHER_PAIRING, store.waiting.value.single().hold)
        owner = null
        assertFalse(store.deliver(id))
        owner = "first"
        reply = { _, _ -> owner = "second"; ShareReceipt(id, "pending") }
        assertTrue(store.deliver(id))
        assertTrue(temp.root.walk().any { it.isFile })
        owner = "first"
        reply = { _, _ -> ShareReceipt("different", "pending") }
        assertTrue(store.deliver(id))
        assertTrue(temp.root.walk().any { it.isFile })
        store.discard(id)
        assertFalse(temp.root.walk().any { it.isFile })
    }

    @Test fun permanentRefusalsNeedExplicitRetryAndTransientFailuresBackOff() = runTest {
        val store = outbox()
        for ((error, reason) in listOf(
            GatewayException.Forbidden() to Hold.AUTH,
            GatewayException.Unauthorized() to Hold.AUTH,
            GatewayException.NotFound() to Hold.UPDATE,
            GatewayException.ServerError(413, null) to Hold.REJECTED,
        )) {
            val id = queue(store)
            reply = { _, _ -> throw error }
            assertFalse(store.deliver(id))
            assertEquals(reason, store.waiting.value.single().hold)
            val count = sent.size
            assertFalse(store.deliver(id))
            assertEquals(count, sent.size)
            store.retry(id)
            for (status in listOf(408, 429, 503)) {
                reply = { _, _ -> throw GatewayException.ServerError(status, null) }
                assertTrue(store.deliver(id))
            }
            store.discard(id)
        }
    }

    @Test fun blockedUplinkDoesNotBlockSavingOrResurrectCancelledCaptures() = runTest {
        val store = outbox()
        val id = queue(store)
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        reply = { _, _ ->
            started.complete(Unit)
            release.await()
            throw GatewayException.Forbidden()
        }
        val sending = async { store.deliver(id) }
        started.await()
        val second = queue(store)
        store.discard(id)
        release.complete(Unit)
        assertFalse(sending.await())
        assertEquals(second, store.waiting.value.single().id)
    }

    @Test fun failedStagingLeavesNoQueuedManifest() = runTest {
        val store = outbox()
        val draft = store.newDraft()
        val item = DraftItem(ShareItem.Attachment("guide", "text/plain"), File(draft, "missing"), 7)
        assertTrue(runCatching { store.save(draft, "first", listOf(item), "") }.isFailure)
        assertTrue(runCatching { store.discard("../") }.isFailure)
        assertTrue(scheduled.isEmpty())
    }

    @Test fun conflictingAppendRequiresOwnerActionAndCannotCreateDuplicates() = runTest {
        val store = outbox()
        val dir = store.newDraft()
        val id = dir.name
        store.save(dir, "first", listOf(DraftItem(ShareItem.Quote("A detail"))), "Remember", appendTo = UUID.randomUUID().toString())
        reply = { _, _ -> throw GatewayException.ServerError(409, null) }
        assertFalse(store.deliver(id))
        assertEquals(Hold.APPEND_CONFLICT, store.waiting.value.single().hold)
        val recovered = outbox()
        recovered.recover()
        assertFalse(recovered.deliver(id))
        owner = "second"
        recovered.saveAsNew(id)
        assertEquals(listOf(id), scheduled)
        owner = "first"
        recovered.saveAsNew(id)
        recovered.saveAsNew(id)
        assertEquals(listOf(id, id), scheduled)
        reply = { note, _ ->
            assertEquals(sent.first().copy(appendTo = null), note)
            ShareReceipt(id, "pending")
        }
        assertFalse(recovered.deliver(id))
        assertEquals(2, sent.size)
        assertTrue(recovered.waiting.value.isEmpty())
    }

    @Test fun appendRetryUsesANewOperationIdAndAcceptsOnlyTheOriginalNoteId() = runTest {
        val store = outbox()
        val draft = store.newDraft()
        val original = UUID.randomUUID().toString()
        store.save(draft, "first", listOf(DraftItem(ShareItem.Quote("Follow-up"))), "", appendTo = original)
        reply = { note, _ -> ShareReceipt(note.id, "pending") }
        assertTrue(store.deliver(draft.name))
        reply = { _, _ -> ShareReceipt(original, "pending") }
        assertFalse(store.deliver(draft.name))
        assertEquals(sent.first(), sent.last())
        assertEquals(draft.name, sent.first().id)
        assertEquals(original, sent.first().appendTo)
        assertTrue(store.waiting.value.isEmpty())
    }
}
