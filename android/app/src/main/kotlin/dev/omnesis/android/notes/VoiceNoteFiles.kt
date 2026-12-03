// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.notes

import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** The audio a note was dictated from, sent with it for the gateway to transcribe. */
data class VoiceNoteAudio(val file: File, val mimeType: String, val ownerKey: String? = null)

/**
 * The one folder that holds dictation audio: recordings in progress, and the audio of
 * notes waiting in the offline queue. Kept out of the cache folder, which Android may
 * empty under storage pressure — a queued note whose phone transcript is empty would
 * then lose the only copy of what was said.
 *
 * Every path that finishes with a file deletes it: a delivered note, a cancelled or
 * edited dictation, a discarded queue row. [sweepOrphans] removes what a killed process
 * left behind. The app holds one instance per folder for the life of its process, so the
 * files an instance named are exactly the ones this process may still be writing or about
 * to queue.
 */
class VoiceNoteFiles(private val directory: File) {

    /**
     * Every file this instance named, by absolute path: recordings from [newRecording] and
     * their adopted names. The sweep never deletes one, whatever its timestamp says, so a
     * recording can't vanish between its first byte and the moment its queue row
     * references it. File timestamps are no guide: the filesystem stamps them from a
     * coarser clock than [System.currentTimeMillis], and the wall clock can step back.
     */
    private val ownPaths: MutableSet<String> = ConcurrentHashMap.newKeySet()

    /** A fresh file for a recording about to start. */
    fun newRecording(extension: String): File {
        directory.mkdirs()
        return File(directory, "$RECORDING_PREFIX${UUID.randomUUID()}.$extension")
            .also { ownPaths += it.absolutePath }
    }

    /**
     * Moves a finished recording to the name of the note it belongs to, so the queue row
     * that references it and the file never drift apart.
     */
    fun adopt(audio: VoiceNoteAudio, noteId: String): VoiceNoteAudio {
        directory.mkdirs()
        if (audio.file.parentFile?.canonicalFile == directory.canonicalFile &&
            audio.file.name.startsWith("$NOTE_PREFIX$noteId-")) return audio
        // A relayed id can arrive again under another pairing. Never overwrite
        // audio a queued row already owns, even when its idempotency key repeats.
        val target = File(directory, "$NOTE_PREFIX$noteId-${UUID.randomUUID()}.${audio.file.extension}")
        ownPaths += target.absolutePath
        if (!audio.file.renameTo(target)) {
            audio.file.copyTo(target, overwrite = true)
            audio.file.delete()
        }
        return audio.copy(file = target)
    }

    /**
     * Deletes files that are not [referenced] by the offline queue and that this instance
     * did not name: what an earlier process left behind. A recording this process started
     * is kept, finished or not, until the path that owns it deletes it.
     */
    fun sweepOrphans(referenced: Set<String>) {
        directory.listFiles()?.forEach { file ->
            val path = file.absolutePath
            if (path !in referenced && path !in ownPaths) file.delete()
        }
    }

    private companion object {
        const val RECORDING_PREFIX = "recording-"
        const val NOTE_PREFIX = "note-"
    }
}
