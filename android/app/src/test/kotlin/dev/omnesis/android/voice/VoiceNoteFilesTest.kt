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
    fun the_sweep_only_removes_unreferenced_files_present_at_startup() {
        val referenced = File(dir, "note-referenced.wav").apply { writeText("a"); setLastModified(1_000) }
        val orphan = File(dir, "recording-abandoned.wav").apply {
            writeText("b")
            assertTrue(setLastModified(System.currentTimeMillis() + 86_400_000))
        }
        val restarted = VoiceNoteFiles(dir)
        val current = restarted.newRecording("wav").apply { writeText("c"); setLastModified(1_000) }
        restarted.sweepOrphans(setOf(referenced.absolutePath))
        assertTrue(referenced.exists())
        assertFalse(orphan.exists())
        assertEquals("c", current.readText())
    }

    @Test
    fun claimed_incoming_audio_stays_with_its_caller_before_adoption() {
        val original = File(dir, "recording-incoming.wav").apply { writeText("original"); setLastModified(1_000) }
        val restarted = VoiceNoteFiles(dir)
        restarted.retainForCapture(VoiceNoteAudio(original, "audio/wav", "owner-a"))
        restarted.sweepOrphans(emptySet())
        restarted.sweepOrphans(emptySet())
        assertEquals("original", original.readText())
    }

    @Test
    fun named_and_adopted_audio_survive_before_their_queue_row_exists() {
        val notYetWritten = files.newRecording("wav")
        files.sweepOrphans(emptySet())
        notYetWritten.writeText("new recording")
        val adopted = files.adopt(
            VoiceNoteAudio(files.newRecording("wav").apply { writeText("adopted audio") }, "audio/wav", "owner-a"),
            "unqueued-note",
        )
        assertTrue(adopted.file.setLastModified(1_000))
        files.sweepOrphans(emptySet())
        assertEquals("new recording", notYetWritten.readText())
        assertEquals("adopted audio", adopted.file.readText())
        assertEquals("owner-a", adopted.ownerKey)
    }
}
