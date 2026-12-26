// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.session

import dev.omnesis.android.transport.dto.DocumentPreview
import dev.omnesis.android.transport.dto.DocumentSummary
import dev.omnesis.android.ui.document.DocumentPictures

/** The paired gateway's document pictures, through whichever session is current when one is asked for. */
class SessionDocumentPictures(private val sessions: SessionManager) : DocumentPictures {
    override suspend fun imageData(preview: DocumentPreview): ByteArray =
        checkNotNull(sessions.session) { "Not paired" }.pictures.imageData(preview)

    override suspend fun forDocuments(ids: Collection<String>, withDescriptions: Boolean): Map<String, DocumentSummary> =
        sessions.session?.search?.documentPictures(ids, withDescriptions).orEmpty()
}
