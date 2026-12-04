// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.notes

import android.content.ContentResolver
import android.net.Uri
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Copy only after the person chooses a destination; recovery never consumes the local audio. */
internal suspend fun exportPendingNoteAudio(resolver: ContentResolver, audio: VoiceNoteAudio, destination: Uri) {
    withContext(Dispatchers.IO) {
        val output = resolver.openOutputStream(destination) ?: throw IOException("No recovery output")
        output.use { target -> audio.file.inputStream().use { it.copyTo(target) } }
    }
}
