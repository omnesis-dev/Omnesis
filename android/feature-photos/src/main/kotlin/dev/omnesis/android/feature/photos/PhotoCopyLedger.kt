// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import java.io.File

/**
 * Which photos have a small copy on the gateway, so every pass can walk the
 * library newest first and send only what is missing. An entry holds the
 * photo's modification time: a photo edited since is out of date and is sent
 * again. One file, one line appended per photo, so an interrupted pass loses
 * nothing it already sent.
 *
 * The entries hold only for one [scope], the gateway stream and photo access
 * they were written under; [open] with another scope starts over.
 */
class PhotoCopyLedger(private val file: File) {
    /** Where a photo stands: its copy is there, still to send, to be tried again later, or never wanted. */
    enum class Standing { SENT, NEEDED, LATER, REFUSED }

    /** [retryAtSec] set: not sent, and not worth another try before then. */
    private data class Entry(val modifiedSec: Long, val retryAtSec: Long?)

    private var scope: String? = null
    private var entries: MutableMap<String, Entry>? = null

    /** Reads the ledger for [scope]. Returns false when what was there belonged to another scope and was dropped. */
    @Synchronized
    fun open(scope: String): Boolean {
        if (entries != null && this.scope == scope) return true
        val lines = if (file.isFile) runCatching { file.readLines() }.getOrDefault(emptyList()) else emptyList()
        val matches = lines.firstOrNull() == SCOPE_PREFIX + scope
        val read = HashMap<String, Entry>()
        if (matches) {
            for (line in lines.drop(1)) {
                val fields = line.split(' ')
                val modified = fields.getOrNull(1)?.toLongOrNull() ?: continue
                read[fields[0]] = Entry(modified, fields.getOrNull(2)?.toLongOrNull())
            }
        } else {
            file.parentFile?.mkdirs()
            file.writeText(SCOPE_PREFIX + scope)
        }
        this.scope = scope
        entries = read
        return matches || lines.isEmpty()
    }

    /** Where [asset] stands as of [nowSec]. */
    @Synchronized
    fun standing(asset: PhotoAssetRef, nowSec: Long): Standing {
        val entry = entries?.get(asset.id) ?: return Standing.NEEDED
        return when {
            entry.modifiedSec == NEVER -> Standing.REFUSED
            entry.modifiedSec != asset.dateModifiedSec -> Standing.NEEDED
            entry.retryAtSec == null -> Standing.SENT
            entry.retryAtSec == REFUSED -> Standing.REFUSED
            nowSec >= entry.retryAtSec -> Standing.NEEDED
            else -> Standing.LATER
        }
    }

    /** Whether [asset] still needs its copy sent, as of [nowSec]. */
    fun needsCopy(asset: PhotoAssetRef, nowSec: Long): Boolean = standing(asset, nowSec) == Standing.NEEDED

    /** The gateway keeps this version of [asset]. */
    fun settle(asset: PhotoAssetRef) = record(asset.id, Entry(asset.dateModifiedSec, null))

    /** The gateway will not take this version of [asset]. */
    fun refuse(asset: PhotoAssetRef) = record(asset.id, Entry(asset.dateModifiedSec, REFUSED))

    /** The photo's document was deleted for good: it is not sent again, whatever happens to the photo. */
    fun settleForGood(asset: PhotoAssetRef) = record(asset.id, Entry(NEVER, null))

    /** This version of [asset] could not be sent; leave it alone until [retryAtSec]. */
    fun postpone(asset: PhotoAssetRef, retryAtSec: Long) = record(asset.id, Entry(asset.dateModifiedSec, retryAtSec))

    @Synchronized
    private fun record(id: String, entry: Entry) {
        val known = entries ?: return
        known[id] = entry
        // The separator leads, so a line cut short by a crash never swallows the next one.
        file.appendText("\n$id ${entry.modifiedSec}" + (entry.retryAtSec?.let { " $it" } ?: ""))
    }

    /** Forget everything, because the copies are gone from the gateway or the pairing is. */
    @Synchronized
    fun clear() {
        scope = null
        entries = null
        file.delete()
    }

    private companion object {
        const val SCOPE_PREFIX = "scope "
        const val NEVER = -1L
        const val REFUSED = Long.MAX_VALUE
    }
}
