// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.AccessCapability
import dev.omnesis.android.transport.dto.AccessGrantRule
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.PrivacyPolicyDeletion
import dev.omnesis.android.transport.dto.PrivacyPolicyFamilySummary
import dev.omnesis.android.transport.dto.PrivacyPolicyVersion
import javax.inject.Inject
import javax.inject.Singleton

// The rules for changing a privacy policy: what may be saved, who a change reaches, when a policy
// can be deleted, and what a refusal says.

/** The gateway's own limits (`packages/gateway/src/http/routes/privacy.ts`), in UTF-16 units as it counts them. */
internal object PrivacyPolicyLimits {
    const val NAME = 120
    const val TEXT = 64_000

    fun acceptsName(name: String): Boolean = name.isNotBlank() && name.trim().length <= NAME

    fun acceptsText(text: String): Boolean = text.isNotBlank() && text.length <= TEXT
}

/** Whether this gateway lets the app change its policies. */
enum class PrivacyPolicyEditability {
    ALLOWED,

    /** The gateway takes policy changes only from its own portal until it is updated. */
    NEEDS_UPDATE,

    /** The gateway has not said yet. */
    UNKNOWN,
}

/** Something to say: one of the app's own sentences, or the one the gateway wrote. */
sealed interface PolicyMessage {
    data class Own(@StringRes val id: Int, val args: List<Any> = emptyList()) : PolicyMessage
    data class Gateway(val text: String) : PolicyMessage
}

@Composable
internal fun PolicyMessage.text(): String = when (this) {
    is PolicyMessage.Own -> stringResource(id, *args.toTypedArray())
    is PolicyMessage.Gateway -> text
}

data class PolicyNotice(val message: PolicyMessage, val failed: Boolean) {
    constructor(@StringRes id: Int, vararg args: Any, failed: Boolean) : this(PolicyMessage.Own(id, args.toList()), failed)
}

/** Text written over a policy and not saved, with the revision it was written over. */
data class PrivacyPolicyDraft(val text: String, val baseRevision: String)

/**
 * Unsaved policy texts, kept while the app runs so leaving a policy never loses one. They are held
 * in memory only, per gateway and policy.
 */
@Singleton
class PrivacyPolicyDraftStore @Inject constructor() {
    private val drafts = mutableMapOf<Pair<String, String>, PrivacyPolicyDraft>()

    operator fun get(gateway: String, familyId: String): PrivacyPolicyDraft? = drafts[gateway to familyId]

    operator fun set(gateway: String, familyId: String, draft: PrivacyPolicyDraft?) {
        if (draft == null) drafts.remove(gateway to familyId) else drafts[gateway to familyId] = draft
    }
}

/**
 * Who a policy reviews answers for: the access levels that name it, with the connections and
 * integrations on each, and the connections no listed level accounts for.
 */
data class PrivacyPolicyAffectedAccess(val levels: List<Level>, val connections: List<String>) {
    data class Level(val name: String, val users: List<String>)

    val isEmpty: Boolean get() = levels.isEmpty() && connections.isEmpty()

    companion object {
        fun of(
            overview: AccessOverview,
            familyId: String,
            now: Long = System.currentTimeMillis(),
        ): PrivacyPolicyAffectedAccess {
            val live = overview.principals.filter { it.revokedAt == null }.flatMap { principal ->
                principal.grants
                    .filter { it.revokedAt == null && (it.expiresAt ?: Long.MAX_VALUE) > now }
                    .map { principal.name to it }
            }.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.first })
            val known = overview.levels.map { it.id }.toSet()
            return PrivacyPolicyAffectedAccess(
                levels = overview.levels.filter { it.rules.reviewedUnder(familyId) }.map { level ->
                    Level(
                        level.name,
                        live.filter { it.second.levelId == level.id }.map { it.first } + level.devices.map { it.name },
                    )
                },
                connections = live
                    .filter { (_, grant) -> grant.levelId !in known && grant.rules.reviewedUnder(familyId) }
                    .map { it.first },
            )
        }

        private fun List<AccessGrantRule>.reviewedUnder(familyId: String): Boolean =
            any { it.capability == AccessCapability.ANSWER && it.release?.policyFamilyId == familyId }
    }
}

/**
 * Why a policy cannot be deleted, or null when it can. The gateway's own reason comes first; a
 * gateway that gives none is only trusted once the policy is known to be unused.
 */
internal fun privacyPolicyDeletionBlocker(
    familyId: String,
    summary: PrivacyPolicyFamilySummary?,
    overview: AccessOverview?,
): PolicyMessage? {
    val deletion = summary?.deletion ?: PrivacyPolicyDeletion.Unreported
    return when {
        deletion is PrivacyPolicyDeletion.Blocked -> PolicyMessage.Gateway(deletion.reason)
        overview?.defaultPolicyFamilyId == familyId -> PolicyMessage.Own(R.string.policy_default_delete_blocked)
        overview != null && !PrivacyPolicyAffectedAccess.of(overview, familyId).isEmpty ->
            PolicyMessage.Own(R.string.policy_used_delete_blocked)
        deletion == PrivacyPolicyDeletion.Allowed -> null
        else -> PolicyMessage.Own(R.string.policy_unverified_delete_blocked)
    }
}

/** Whether the gateway refused a write because the policy's text changed since it was read. */
internal fun isPrivacyPolicyConflict(error: Throwable): Boolean =
    (error as? GatewayException.ServerError)?.code == "PRIVACY_POLICY_CONFLICT"

/** What a refused policy change says. */
internal fun privacyPolicyFailure(error: Throwable): PolicyMessage = when (error) {
    is PolicyChangedException -> PolicyMessage.Own(R.string.policy_conflict_refresh)
    is GatewayException.Forbidden -> PolicyMessage.Own(R.string.policy_error_forbidden)
    is GatewayException.NotFound -> PolicyMessage.Own(R.string.policy_error_gone)
    is GatewayException.Unauthorized -> PolicyMessage.Own(R.string.policy_error_unauthorized)
    is GatewayException.ServerError ->
        if (error.code == "POLICY_NAME_TAKEN") PolicyMessage.Own(R.string.policy_error_name_taken)
        else gatewaySentence(error) ?: PolicyMessage.Own(R.string.policy_error_failed)
    is GatewayException.Decoding, is GatewayException.InvalidResponse -> PolicyMessage.Own(R.string.policy_error_failed)
    else -> PolicyMessage.Own(R.string.policy_error_unreachable)
}

/** The sentence the gateway wrote about a refusal; an answer without its error envelope has none. */
internal fun gatewaySentence(error: GatewayException.ServerError): PolicyMessage? =
    (error.userMessage ?: error.body?.takeIf { error.code != null && it.isNotBlank() })?.let(PolicyMessage::Gateway)

/** What made a saved version, as the history lists it. */
internal fun privacyPolicyVersionAction(version: PrivacyPolicyVersion): PolicyMessage = when (version.action) {
    "bootstrap" -> PolicyMessage.Own(R.string.policy_action_initial)
    "edit" -> PolicyMessage.Own(R.string.policy_action_edited)
    "fork" -> PolicyMessage.Own(R.string.policy_action_copied)
    "template" -> PolicyMessage.Own(R.string.policy_action_template)
    "restore", "revert" -> version.restoredFromVersion
        ?.let { PolicyMessage.Own(R.string.policy_action_restored_version, listOf(it)) }
        ?: PolicyMessage.Own(R.string.policy_action_restored)
    else -> PolicyMessage.Own(R.string.policy_action_changed)
}
