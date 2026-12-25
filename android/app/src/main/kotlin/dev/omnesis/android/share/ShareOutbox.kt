// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.Context
import android.net.Uri
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.notes.CaptureZone
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.transport.dto.ShareNote
import dev.omnesis.android.transport.dto.ShareReceipt
import dev.omnesis.android.transport.gatewayCaptureOwnerKey
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

internal data class Destination(
    val key: String,
    val label: String,
    val admin: Boolean,
    val current: () -> Boolean,
    val send: suspend (ShareNote, Map<Int, File>) -> ShareReceipt,
)

@Serializable
private data class StoredShare(val owner: String, val note: ShareNote, val files: Map<Int, String>)

internal enum class Hold { OTHER_PAIRING, AUTH, UPDATE, REJECTED, APPEND_CONFLICT, DAMAGED }
internal data class WaitingShare(val id: String, val capturedAt: String, val count: Int, val hold: Hold?)

/**
 * Every draft is an app-private directory. An atomic rename publishes the entire manifest and
 * all selected streams together. Neither a provider URI nor its display name becomes a path.
 * When the process restarts, only uncommitted drafts and acknowledged remnants are swept.
 */
internal class ShareOutbox(
    private val root: File,
    private val destination: () -> Destination?,
    private val schedule: (String) -> Unit,
    private val remember: (String, String, String) -> Unit = { _, _, _ -> },
) {
    private val mutex = Mutex()
    private val draftRoot = File(root, "draft")
    private val pending = File(root, "pending")
    private val entries = MutableStateFlow<List<WaitingShare>>(emptyList())
    val waiting = entries.asStateFlow()
    private var started = false

    private fun start() {
        if (!started) {
            draftRoot.deleteRecursively()
            started = true
        }
    }

    suspend fun newDraft(): File = withContext(Dispatchers.IO) {
        mutex.withLock {
            start()
            File(draftRoot, UUID.randomUUID().toString()).also { check(it.mkdirs()) }
        }
    }

    suspend fun save(folder: File, owner: String, items: List<DraftItem>, text: String, now: Instant = Instant.now(), appendTo: String? = null) =
        withContext(Dispatchers.IO + NonCancellable) {
            mutex.withLock {
                val target = requireNotNull(destination())
                require(target.key == owner && target.admin && target.current())
                require(folder.parentFile == draftRoot && folder.isDirectory)
                require(items.size in 1..MAX_ITEMS && text.length <= 8192)
                val files = mutableMapOf<Int, String>()
                var total = 0L
                items.forEachIndexed { i, draft ->
                    when (val item = draft.payload) {
                        is ShareItem.Attachment -> {
                            val file = requireNotNull(draft.file)
                            require(file.parentFile == folder && file.isFile && file.length() == draft.size)
                            require(validShareFile(item, file, uploading = true))
                            total += draft.size
                            require(total <= MAX_BYTES)
                            files[i] = file.name
                        }
                        is ShareItem.Link -> require(item.enrich == LinkDepth.OFF || target.admin)
                        is ShareItem.Quote -> Unit
                    }
                }
                val zone = CaptureZone.at(now, ZoneId.systemDefault())
                val note = ShareNote(
                    folder.name, now.toString(), "android-share", items.map { it.payload },
                    text.trim().ifEmpty { null }, zone?.id, zone?.utcOffsetSeconds, appendTo,
                )
                // Only selected files enter the queue. Keep the draft intact if persistence fails.
                val ready = File(draftRoot, UUID.randomUUID().toString())
                check(ready.mkdir())
                try {
                    // Android denies hard links in app data. Sync independent copies before publication.
                    files.forEach { (index, name) ->
                        val expected = items[index].size
                        File(folder, name).inputStream().use { input ->
                            check(copyBounded(input, File(ready, name), expected) == expected)
                        }
                    }
                    val body = OmnesisJson.encodeToString(StoredShare(owner, note, files))
                    File(ready, "manifest").outputStream().use { it.write(body.toByteArray()); it.fd.sync() }
                    pending.mkdirs()
                    check(target.current() && ready.renameTo(File(pending, note.id)))
                } finally { ready.deleteRecursively() }
                folder.deleteRecursively()
                // WorkManager persists a job for each id. A new save cannot race a finishing drain.
                // If scheduling fails the foreground recovery path below still owns the committed note.
                runCatching { schedule(note.id) }
                refresh()
            }
        }

    private fun read(folder: File): StoredShare {
        val stored = OmnesisJson.decodeFromString<StoredShare>(File(folder, "manifest").readText())
        require(stored.note.id == folder.name)
        stored.note.items.forEachIndexed { index, item ->
            if (item is ShareItem.Attachment) {
                val name = stored.files.getValue(index)
                require(UUID.fromString(name).toString() == name && File(folder, name).isFile)
            }
        }
        return stored
    }

    private fun refresh() {
        val key = destination()?.key
        entries.value = pending.listFiles().orEmpty().filter { it.isDirectory }.map { folder ->
            try {
                val stored = read(folder)
                val hold = File(folder, "hold")
                val reason = when {
                    stored.owner != key -> Hold.OTHER_PAIRING
                    hold.exists() -> Hold.valueOf(hold.readText())
                    else -> null
                }
                WaitingShare(folder.name, stored.note.capturedAt, stored.note.items.size, reason)
            } catch (_: Exception) { WaitingShare(folder.name, "", 0, Hold.DAMAGED) }
        }.sortedBy { it.capturedAt }
    }

    suspend fun recover() = withContext(Dispatchers.IO) {
        mutex.withLock {
            start()
            refresh()
            entries.value.filter { it.hold == null }.forEach { runCatching { schedule(it.id) } }
        }
    }

    suspend fun retry(id: String) = withContext(Dispatchers.IO) {
        mutex.withLock {
            val folder = folder(id)
            if (!folder.exists() || read(folder).owner != destination()?.key) return@withLock
            File(folder, "hold").delete()
            schedule(id)
            refresh()
        }
    }

    /** Only a definite 409 on append can offer conversion. Reuse the operation ID so
     * a late acknowledgement or double tap cannot create a second capture. */
    suspend fun saveAsNew(id: String) = withContext(Dispatchers.IO) {
        mutex.withLock {
            val folder = folder(id)
            val hold = File(folder, "hold")
            if (!hold.isFile || hold.readText() != Hold.APPEND_CONFLICT.name) return@withLock
            val stored = read(folder)
            val target = destination() ?: return@withLock
            if (!target.admin || stored.owner != target.key || !target.current()) return@withLock
            val temp = File(folder, "replacement")
            try {
                // A process death after rename but before hold removal can safely repeat this step.
                val next = stored.copy(note = stored.note.copy(appendTo = null))
                val bytes = OmnesisJson.encodeToString(next).toByteArray()
                temp.outputStream().use { it.write(bytes); it.fd.sync() }
                if (!temp.renameTo(File(folder, "manifest")) || !hold.delete()) return@withLock
                runCatching { schedule(id) }
            } catch (_: java.io.IOException) {
                // Keep the held row for another attempt when there is room to persist the manifest.
            } finally {
                temp.delete()
                refresh()
            }
        }
    }

    private fun folder(id: String): File {
        require(UUID.fromString(id).toString() == id)
        return File(pending, id)
    }

    private fun remove(folder: File) {
        if (!folder.exists()) return
        draftRoot.mkdirs()
        val discarded = File(draftRoot, UUID.randomUUID().toString())
        if (folder.renameTo(discarded)) discarded.deleteRecursively() else check(folder.deleteRecursively())
    }

    suspend fun discard(id: String) = withContext(Dispatchers.IO) {
        mutex.withLock { remove(folder(id)); refresh() }
    }

    /** True asks WorkManager to retry. Hold deterministic refusals for explicit recovery. */
    suspend fun deliver(id: String): Boolean = withContext(Dispatchers.IO) {
        // Network work is outside the filesystem lock, so another save, cancel or edit never waits for the uplink.
        val folder = folder(id)
        val (stored, target) = mutex.withLock {
            val stored = try { read(folder) } catch (_: Exception) { refresh(); return@withContext false }
            val target = destination()
            if (stored.owner != target?.key || !target.admin || File(folder, "hold").exists()) {
                refresh()
                return@withContext false
            }
            stored to target
        }
        if (!target.current()) return@withContext true
        val eligible = stored.note.items.withIndex().all { (index, item) ->
            item !is ShareItem.Attachment || validShareFile(item, File(folder, stored.files.getValue(index)), uploading = true)
        }
        val failure = if (!eligible) Hold.REJECTED else try {
            val receipt = target.send(stored.note, stored.files.mapValues { File(folder, it.value) })
            if (receipt.id != (stored.note.appendTo ?: id) || receipt.status !in setOf("pending", "ready", "partial")) return@withContext true
            null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: GatewayException.Unauthorized) { Hold.AUTH }
        catch (_: GatewayException.Forbidden) { Hold.AUTH }
        catch (_: GatewayException.NotFound) { Hold.UPDATE }
        catch (error: GatewayException.ServerError) {
            if (error.status !in 400..499 || error.status in setOf(408, 425, 429)) return@withContext true
            if (error.status == 409 && stored.note.appendTo != null) Hold.APPEND_CONFLICT else Hold.REJECTED
        } catch (_: Exception) { return@withContext true }
        mutex.withLock {
            if (!folder.exists()) return@withLock false
            if (!target.current()) return@withLock true
            if (failure == null) {
                remember(stored.owner, stored.note.appendTo ?: id, stored.note.capturedAt)
                remove(folder)
            } else File(folder, "hold").writeText(failure.name)
            refresh()
            false
        }
    }
}

@Singleton
internal class SharedNotes @Inject constructor(
    @ApplicationContext context: Context,
    private val session: SessionManager,
    preferences: SharePreferences,
) {
    val outbox = ShareOutbox(File(context.noBackupFilesDir, "shared-notes"), ::destination,
        { id -> ShareUploadWorker.schedule(context, id) }, preferences::remember)

    fun destination(): Destination? {
        val captured = session.session ?: return null
        val pairing = captured.pairing
        return Destination(
            gatewayCaptureOwnerKey(pairing.url, pairing.deviceId) ?: return null,
            pairing.gatewayName ?: Uri.parse(pairing.url).host.orEmpty(),
            "admin" in pairing.scopes,
            { session.session === captured && session.current() != null },
            captured.notes::share,
        )
    }
}
