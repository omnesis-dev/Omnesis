// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

/**
 * `POST /admin/source-document-profiles`: what the documents of each source
 * type a device hosts can be asked about. The gateway keeps one profile per
 * source type and merges a publication into the rest, so a device names only
 * its own source types.
 */
@Serializable
data class SourceDocumentProfilesBody(val entries: List<SourceDocumentProfileEntry>)

@Serializable
data class SourceDocumentProfileEntry(
    val sourceType: String,
    /**
     * The version of the source's output the profile describes. The gateway
     * replaces a stored profile only with one of an equal or higher version.
     */
    val outputRevision: Int,
    val profile: DocumentEventProfile,
)

@Serializable
data class DocumentEventProfile(
    val documentTypes: List<String>,
    val personRoles: List<String>,
    val items: DocumentItemsProfile,
    val metadataFields: List<DocumentMetadataFieldSpec>,
)

/** What the items of a source's documents are, and what each one carries. */
@Serializable
data class DocumentItemsProfile(
    /** The singular word for one item, in English. */
    val noun: String,
    val authored: Boolean,
    val threaded: Boolean,
    val flags: List<String>,
)

@Serializable
data class DocumentMetadataFieldSpec(
    val path: String,
    /** `string`, `number`, `boolean` or `string-array`. */
    val type: String,
    val description: String,
)

@Serializable
data class SourceDocumentProfilesResponse(
    /** Profiles stored. */
    val count: Int = 0,
    /** Profiles left out because the gateway holds a newer one. */
    val skipped: Int = 0,
)
