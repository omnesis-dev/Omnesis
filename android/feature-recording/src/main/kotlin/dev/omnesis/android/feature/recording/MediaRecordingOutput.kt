// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import java.io.IOException

/**
 * The phone's speaker, for one chunk at a time. Plays on the media volume with audio focus of its
 * own, so other sound stops while it plays, and gives way when another app takes the focus or the
 * headphones come out. Used from the main thread.
 */
class MediaRecordingOutput(private val context: Context) : RecordingAudioOutput {
    private val audioManager = context.getSystemService(AudioManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var player: MediaPlayer? = null
    private var focus: AudioFocusRequest? = null
    private var unplugged: BroadcastReceiver? = null

    override val currentPosition: Long get() = player?.currentPosition?.toLong() ?: 0

    override fun play(audio: ByteArray, offset: Long, onFinish: () -> Unit, onInterrupted: () -> Unit) {
        stop()
        val attributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(attributes)
            .setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener({ change -> if (change < 0) onInterrupted() }, main)
            .build()
        // Refused during a call: nothing may be heard now.
        if (audioManager.requestAudioFocus(request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            throw IOException("another app holds the sound")
        }
        focus = request
        val next = MediaPlayer()
        player = next
        try {
            next.setAudioAttributes(attributes)
            next.setDataSource(HeldAudio(audio))
            next.setOnCompletionListener { onFinish() }
            next.setOnErrorListener { _, _, _ ->
                onInterrupted()
                true
            }
            next.prepare()
            if (offset > 0) next.seekTo(offset.coerceAtMost(next.duration.toLong()), MediaPlayer.SEEK_CLOSEST)
            next.start()
        } catch (error: RuntimeException) {
            stop()
            throw IOException("the audio could not be played", error)
        } catch (error: IOException) {
            stop()
            throw error
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) = onInterrupted()
        }
        unplugged = receiver
        ContextCompat.registerReceiver(
            context,
            receiver,
            IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    override fun stop() {
        unplugged?.let(context::unregisterReceiver)
        unplugged = null
        player?.release()
        player = null
        focus?.let(audioManager::abandonAudioFocusRequest)
        focus = null
    }

    /** Audio in memory, as the player reads it. */
    private class HeldAudio(private val audio: ByteArray) : MediaDataSource() {
        override fun getSize(): Long = audio.size.toLong()

        override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            if (position >= audio.size) return -1
            val count = minOf(size, audio.size - position.toInt())
            audio.copyInto(buffer, offset, position.toInt(), position.toInt() + count)
            return count
        }

        override fun close() = Unit
    }
}
