// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import dev.omnesis.android.transport.client.VoiceClip
import java.io.File
import java.io.IOException

/** Records someone reading the enrolment passage while the page is open. */
interface VoiceClipRecorder {
    /** False when the microphone could not be opened. [onInterrupted] runs when a call or another app takes it. */
    fun start(onInterrupted: () -> Unit): Boolean

    /** Ends the clip and hands it over; null when nothing usable was recorded. */
    fun finish(): VoiceClip?

    /** Ends the clip and drops it. */
    fun cancel()
}

/**
 * [VoiceClipRecorder] over [MediaRecorder], which can only write to a file: the clip goes to this
 * app's own storage, outside backups, and is deleted as soon as it is read or dropped.
 */
class MediaVoiceClipRecorder(private val context: Context) : VoiceClipRecorder {
    private val audioManager = context.getSystemService(AudioManager::class.java)
    private val file = File(context.noBackupFilesDir, "voice-enrolment.m4a")
    private var recorder: MediaRecorder? = null
    private var focus: AudioFocusRequest? = null

    override fun start(onInterrupted: () -> Unit): Boolean {
        cancel()
        val next = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            MediaRecorder(context)
        } else {
            @Suppress("DEPRECATION")
            MediaRecorder()
        }
        try {
            next.setAudioSource(MediaRecorder.AudioSource.MIC)
            next.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            next.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            next.setAudioSamplingRate(SAMPLE_RATE_HZ)
            next.setAudioEncodingBitRate(BIT_RATE)
            next.setAudioChannels(1)
            next.setOutputFile(file.absolutePath)
            next.prepare()
            next.start()
        } catch (_: IOException) {
            next.release()
            file.delete()
            return false
        } catch (_: RuntimeException) {
            next.release()
            file.delete()
            return false
        }
        recorder = next
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener({ change -> if (change < 0) onInterrupted() }, Handler(Looper.getMainLooper()))
            .build()
        audioManager.requestAudioFocus(request)
        focus = request
        return true
    }

    override fun finish(): VoiceClip? {
        val usable = close()
        val audio = if (usable) runCatching { file.readBytes() }.getOrNull() else null
        file.delete()
        return audio?.takeIf { it.isNotEmpty() }?.let { VoiceClip(it, "voice.m4a", "audio/mp4") }
    }

    override fun cancel() {
        close()
        file.delete()
    }

    private fun close(): Boolean {
        focus?.let(audioManager::abandonAudioFocusRequest)
        focus = null
        val open = recorder ?: return false
        recorder = null
        return try {
            open.stop()
            true
        } catch (_: RuntimeException) {
            // Stopped before any audio was written.
            false
        } finally {
            open.release()
        }
    }

    private companion object {
        const val SAMPLE_RATE_HZ = 16_000
        const val BIT_RATE = 64_000
    }
}
