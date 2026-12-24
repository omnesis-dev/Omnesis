// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

/** The people on one document. The gateway may list fewer than [total]. */
@Serializable
data class DocumentPeople(
    @Serializable(with = LenientDocumentPersonListSerializer::class)
    val people: List<DocumentPerson> = emptyList(),
    val total: Int? = null,
)

@Serializable
data class DocumentPerson(val personId: String, val canonicalName: String, val isSelf: Boolean = false)

object LenientDocumentPersonListSerializer : LenientListSerializer<DocumentPerson>(DocumentPerson.serializer())

/** Body of `POST /documents/people-bulk`. */
@Serializable
data class DocumentPeopleBody(val ids: List<String>)

/** `POST /documents/people-bulk`: the people by document id. */
@Serializable
data class DocumentPeopleResponse(val docs: Map<String, DocumentPeople> = emptyMap())
