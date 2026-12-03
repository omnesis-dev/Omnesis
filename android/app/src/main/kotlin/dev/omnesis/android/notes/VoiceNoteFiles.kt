// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.notes

import java.io.File
import java.util.UUID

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
 * left behind. The app shares one instance per folder for the life of its process;
 * its startup snapshot separates prior leftovers from current recordings.
 */
class VoiceNoteFiles(private val directory: File) {

    // Only files already present when this process's shared audio owner starts
    // can be abandoned by a prior process. Filesystem timestamps cannot prove
    // that: they may be coarser than the clock or move backwards.
    private val orphanCandidates = directory.listFiles().orEmpty()
        .filter { it.isFile }.map { it.absolutePath }.toMutableSet()

    /** A fresh file for a recording about to start. */
    @Synchronized
    fun newRecording(extension: String): File {
        directory.mkdirs()
        return File(directory, "$RECORDING_PREFIX${UUID.randomUUID()}.$extension").also {
            orphanCandidates.remove(it.absolutePath)
        }
    }

    /** Claim incoming audio before suspension, while its caller still owns the original file. */
    @Synchronized
    fun retainForCapture(audio: VoiceNoteAudio) {
        orphanCandidates.remove(audio.file.absolutePath)
    }

    /**
     * Moves a finished recording to the name of the note it belongs to, so the queue row
     * that references it and the file never drift apart.
     */
    @Synchronized
    fun adopt(audio: VoiceNoteAudio, noteId: String): VoiceNoteAudio {
        retainForCapture(audio)
        directory.mkdirs()
        if (audio.file.parentFile?.canonicalFile == directory.canonicalFile &&
            audio.file.name.startsWith("$NOTE_PREFIX$noteId-")) return audio
        // A relayed id can arrive again under another pairing. Never overwrite
        // audio a queued row already owns, even when its idempotency key repeats.
        val target = File(directory, "$NOTE_PREFIX$noteId-${UUID.randomUUID()}.${audio.file.extension}")
        orphanCandidates.remove(target.absolutePath)
        if (!audio.file.renameTo(target)) {
            audio.file.copyTo(target, overwrite = true)
            audio.file.delete()
        }
        return audio.copy(file = target)
    }

    /**
     * Deletes unreferenced files left from before this shared audio owner started.
     * New recordings and claimed incoming audio stay with their callers regardless
     * of timestamp; queued and recovery audio stays with its persisted row.
     */
    @Synchronized
    fun sweepOrphans(referenced: Set<String>) {
        val candidates = orphanCandidates.iterator()
        while (candidates.hasNext()) {
            val path = candidates.next()
            if (path in referenced) continue
            val file = File(path)
            if (!file.exists() || file.delete()) candidates.remove()
        }
    }

    private companion object {
        const val RECORDING_PREFIX = "recording-"
        const val NOTE_PREFIX = "note-"
    }
}
