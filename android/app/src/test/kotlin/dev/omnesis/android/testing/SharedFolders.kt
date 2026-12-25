// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.testing

import androidx.core.content.FileProvider

/**
 * Makes the file provider read its folders again. It keeps them for the whole process, while every
 * Robolectric test has a cache folder of its own, so only the first test to share a file could.
 */
internal fun forgetSharedFolders() {
    val folders = FileProvider::class.java.getDeclaredField("sCache").apply { isAccessible = true }.get(null) as MutableMap<*, *>
    synchronized(folders) { folders.clear() }
}
