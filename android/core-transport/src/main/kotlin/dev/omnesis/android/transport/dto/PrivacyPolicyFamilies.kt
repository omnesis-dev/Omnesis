// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/**
 * One privacy policy family as `GET /admin/privacy/policies` lists it: the
 * name an operator gave it, the revision currently in force, and the grants
 * whose answer release names it. An archived family carries the instant it
 * was archived; a live one carries null. Unknown fields are ignored by
 * [OmnesisJson], so a gateway that extends the summary keeps decoding.
 */
@Serializable
data class PrivacyPolicyFamilySummary(
    val id: String = "",
    val name: String = "",
    val currentRevision: String = "",
    val currentVersion: Int = 0,
    val updatedAt: Long? = null,
    val archivedAt: Long? = null,
    val affectedGrantIds: List<String> = emptyList(),
    @SerialName("deletionBlockedReason")
    val deletion: PrivacyPolicyDeletion = PrivacyPolicyDeletion.Unreported,
)

/** Whether the gateway would let a policy be deleted: a reason when not, null when it would. */
@Serializable(with = PrivacyPolicyDeletionSerializer::class)
sealed interface PrivacyPolicyDeletion {
    /** The gateway does not say. */
    data object Unreported : PrivacyPolicyDeletion
    data object Allowed : PrivacyPolicyDeletion
    data class Blocked(val reason: String) : PrivacyPolicyDeletion
}

object PrivacyPolicyDeletionSerializer : KSerializer<PrivacyPolicyDeletion> {
    private val reason = String.serializer().nullable
    override val descriptor: SerialDescriptor = reason.descriptor

    override fun deserialize(decoder: Decoder): PrivacyPolicyDeletion =
        decoder.decodeSerializableValue(reason)?.let(PrivacyPolicyDeletion::Blocked) ?: PrivacyPolicyDeletion.Allowed

    override fun serialize(encoder: Encoder, value: PrivacyPolicyDeletion) =
        encoder.encodeSerializableValue(reason, (value as? PrivacyPolicyDeletion.Blocked)?.reason)
}

@Serializable
data class PrivacyPolicyFamiliesPage(
    val policies: List<PrivacyPolicyFamilySummary> = emptyList(),
)

/** A gateway-provided text a new policy can start from. */
@Serializable
data class PrivacyPolicyTemplate(
    val id: String,
    val name: String,
    val description: String = "",
    val isDefault: Boolean = false,
)

@Serializable
data class PrivacyPolicyTemplatesPage(val templates: List<PrivacyPolicyTemplate>)

/**
 * One saved version of a policy, without its text. [action] says what made it; a value this app
 * does not know reads as a plain change.
 */
@Serializable
data class PrivacyPolicyVersion(
    val familyVersion: Int,
    val revision: String,
    val createdAt: Long? = null,
    val action: String? = null,
    val restoredFromVersion: Int? = null,
)

/** A page of a policy's versions, newest first. */
@Serializable
data class PrivacyPolicyHistoryPage(
    val versions: List<PrivacyPolicyVersion>,
    val pageInfo: PageInfo = PageInfo(),
) {
    /** [nextBeforeVersion] continues into older versions; null on the last page. */
    @Serializable
    data class PageInfo(val nextBeforeVersion: Int? = null)
}

@Serializable
data class PrivacyPolicyVersionText(val policy: String)

@Serializable
data class PrivacyPolicyVersionEnvelope(val version: PrivacyPolicyVersionText)
