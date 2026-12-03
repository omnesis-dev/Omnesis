// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.voice

import dev.omnesis.android.notes.VoiceNoteAudio
import dev.omnesis.android.notes.VoiceNoteFiles
import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceNoteFilesTest {

    private val dir: File = Files.createTempDirectory("voice-notes").toFile()
    private val files = VoiceNoteFiles(dir)

    @After fun tearDown() {
        dir.deleteRecursively()
    }

    @Test
    fun adopting_a_recording_renames_it_after_its_note() {
        val recording = files.newRecording("wav").apply { writeText("audio") }
        val adopted = files.adopt(VoiceNoteAudio(recording, "audio/wav"), "note-id-1")
        assertTrue(adopted.file.name.startsWith("note-note-id-1-"))
        assertEquals("wav", adopted.file.extension)
        assertEquals("audio/wav", adopted.mimeType)
        assertEquals("audio", adopted.file.readText())
        assertFalse(recording.exists())
        assertEquals(adopted, files.adopt(adopted, "note-id-1"))
    }

    @Test
    fun repeatedNoteIdNeverOverwritesAnotherPairingsQueuedAudio() {
        val first = files.adopt(VoiceNoteAudio(files.newRecording("wav").apply { writeText("audio-a") }, "audio/wav", "owner-a"), "same-note-id")
        val second = files.adopt(VoiceNoteAudio(files.newRecording("wav").apply { writeText("audio-b") }, "audio/wav", "owner-b"), "same-note-id")
        assertTrue(first.file != second.file)
        assertEquals("audio-a", first.file.readText())
        assertEquals("audio-b", second.file.readText())
        assertEquals("owner-a", first.ownerKey)
        assertEquals("owner-b", second.ownerKey)
    }

    @Test
    fun the_sweep_keeps_referenced_files_and_every_file_this_process_named() {
        val earlierProcess = VoiceNoteFiles(dir)
        val referenced = earlierProcess.newRecording("wav").apply { writeText("a") }
        val orphan = earlierProcess.newRecording("wav").apply { writeText("b") }
        // Timestamps are no guide: these read as older than everything else in the folder.
        val recording = files.newRecording("wav").apply { writeText("c"); setLastModified(1_000) }
        val adopted = files.adopt(
            VoiceNoteAudio(files.newRecording("wav").apply { writeText("d") }, "audio/wav"), "note-id-2",
        ).file.apply { setLastModified(1_000) }
        val notYetWritten = files.newRecording("wav")

        files.sweepOrphans(setOf(referenced.absolutePath))
        notYetWritten.writeText("e")
        files.sweepOrphans(setOf(referenced.absolutePath))

        assertTrue(referenced.exists())
        assertFalse(orphan.exists())
        assertTrue(recording.exists())
        assertTrue(adopted.exists())
        assertTrue(notYetWritten.exists())
    }
}
