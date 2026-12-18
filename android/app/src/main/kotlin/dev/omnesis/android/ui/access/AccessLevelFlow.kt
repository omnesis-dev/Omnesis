// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.*

/**
 * The screens of the level flow. [ELICITATION] is never a step of a new level's walk: the level starts at the default
 * and changes it from the review, as a saved level does from its page.
 */
enum class AccessLevelPage { OVERVIEW, NAME, PERMISSIONS, ANSWER_DATA, DIRECT_CHOICE, DIRECT_DATA, FUTURE, RELEASE, WATCHES, ELICITATION, REVIEW }
/** The three capabilities in the order every list states them, so a capability keeps its place wherever they are listed. */
internal val ACCESS_CAPABILITIES = listOf(AccessCapability.ANSWER, AccessCapability.DIRECT, AccessCapability.NOTES)
/** A capability as an audience and a filter revision name it: "answer". */
internal val AccessCapability.wire: String get() = name.lowercase()
/** The title of the capability a wire name stands for. */
internal fun capabilityTitle(wire: String): String = ACCESS_CAPABILITIES.firstOrNull { it.wire == wire }?.title ?: wire
internal val AccessCapability.title: String get() = when (this) {
    AccessCapability.ANSWER -> "Answer"
    AccessCapability.DIRECT -> "Direct"
    AccessCapability.NOTES -> "Notes"
}
internal val AccessCapability.explanation: String @Composable get() = stringResource(when (this) {
    AccessCapability.ANSWER -> R.string.access_flow_answer_explanation
    AccessCapability.DIRECT -> R.string.access_flow_direct_explanation
    AccessCapability.NOTES -> R.string.access_flow_notes_explanation
})
/** What allowing the capability gives up, said beside its explanation. */
internal val AccessCapability.warning: String? @Composable get() = if (this == AccessCapability.DIRECT) stringResource(R.string.access_flow_direct_warning) else null
/**
 * The steps of a new level. Direct is one step: beside Answer it first asks whether to use Answer's
 * sources ([AccessLevelPage.DIRECT_CHOICE]), and lists Direct's own accounts on the same screen when not.
 */
internal fun AccessLevelDraft.createPages(): List<AccessLevelPage> = buildList {
    add(AccessLevelPage.PERMISSIONS)
    if (rule(AccessCapability.ANSWER) != null) add(AccessLevelPage.ANSWER_DATA)
    if (rule(AccessCapability.DIRECT) != null) add(if (rule(AccessCapability.ANSWER) != null) AccessLevelPage.DIRECT_CHOICE else AccessLevelPage.DIRECT_DATA)
    if (readingCapabilities.isNotEmpty()) add(AccessLevelPage.FUTURE)
    if (rule(AccessCapability.ANSWER) != null) add(AccessLevelPage.RELEASE)
    if (showsWatches) add(AccessLevelPage.WATCHES)
    add(AccessLevelPage.REVIEW)
}
internal fun AccessLevelPage.capability(): AccessCapability? = when (this) {
    AccessLevelPage.ANSWER_DATA -> AccessCapability.ANSWER
    AccessLevelPage.DIRECT_DATA, AccessLevelPage.DIRECT_CHOICE -> AccessCapability.DIRECT
    else -> null
}
/** The question a step asks. One title serves Direct whether its accounts are edited alone or chosen beside Answer. */
@StringRes
internal fun AccessLevelPage.questionRes(creating: Boolean): Int = when (this) {
    AccessLevelPage.OVERVIEW -> R.string.access_flow_question_overview
    AccessLevelPage.NAME -> R.string.access_flow_question_name
    AccessLevelPage.PERMISSIONS -> R.string.access_flow_question_permissions
    AccessLevelPage.ANSWER_DATA -> R.string.access_flow_question_answer_data
    AccessLevelPage.DIRECT_CHOICE, AccessLevelPage.DIRECT_DATA -> R.string.access_flow_question_direct_data
    AccessLevelPage.FUTURE -> R.string.access_flow_question_future
    AccessLevelPage.RELEASE -> R.string.access_flow_question_release
    AccessLevelPage.WATCHES -> R.string.access_flow_question_watches
    AccessLevelPage.ELICITATION -> R.string.access_flow_question_elicitation
    AccessLevelPage.REVIEW -> if (creating) R.string.access_flow_question_review_create else R.string.access_flow_question_review_edit
}
@Composable
internal fun AccessLevelPage.question(creating: Boolean): String = stringResource(questionRes(creating))
internal val AccessLevelPage.subtitle: String? @Composable get() = when (this) {
    AccessLevelPage.DIRECT_CHOICE, AccessLevelPage.DIRECT_DATA -> stringResource(R.string.access_flow_direct_subtitle)
    AccessLevelPage.ELICITATION -> stringResource(R.string.access_flow_elicitation_detail)
    else -> null
}
internal const val NO_PERMISSION_MESSAGE = "Choose at least one permission."
internal fun noSourceMessage(capability: AccessCapability): String = "Select at least one source for ${capability.title}."
/** What a capability whose boundary names more accounts than the gateway accepts says, whether it lists the allowed accounts or the blocked ones. */
internal fun tooManySourcesMessage(capability: AccessCapability): String = "${capability.title} can record at most $MAX_ACCESS_SOURCE_IDS source selections."

/** Why a step cannot be left as it stands, or null when it can. The review states the first thing any step would. */
internal fun AccessLevelDraft.pageError(page: AccessLevelPage, overview: AccessOverview): String? = when (page) {
    AccessLevelPage.NAME -> nameError(overview)
    AccessLevelPage.PERMISSIONS -> NO_PERMISSION_MESSAGE.takeIf { rules.isEmpty() }
    AccessLevelPage.ANSWER_DATA -> dataError(AccessCapability.ANSWER, overview)
    AccessLevelPage.DIRECT_DATA, AccessLevelPage.DIRECT_CHOICE -> dataError(AccessCapability.DIRECT, overview)
    AccessLevelPage.RELEASE -> RELEASE_CHOICE_MESSAGE.takeIf { !releaseValid(overview) }
    AccessLevelPage.WATCHES -> watchesError
    AccessLevelPage.REVIEW -> NO_PERMISSION_MESSAGE.takeIf { rules.isEmpty() } ?: nameError(overview) ?: permissionsError(overview)
    else -> null
}
/** Why the level's permissions cannot be saved, whatever its name; null when they can. */
internal fun AccessLevelDraft.permissionsError(overview: AccessOverview): String? = NO_PERMISSION_MESSAGE.takeIf { rules.isEmpty() }
    ?: readingCapabilities.firstNotNullOfOrNull { dataError(it, overview) }
    ?: RELEASE_CHOICE_MESSAGE.takeIf { !releaseValid(overview) }
    ?: watchesError
/** What a reviewed Answer without a usable privacy policy says, on its own step and on the review. */
internal const val RELEASE_CHOICE_MESSAGE = "Choose a privacy policy for Answer, or explicitly choose unreviewed release."
/** What a step that chooses accounts says under its list while the choice cannot be saved. */
internal fun AccessLevelDraft.accountsNote(page: AccessLevelPage, overview: AccessOverview): String? = page.capability()?.let { dataError(it, overview) }
internal fun AccessLevelDraft.isChangedFrom(level: AccessLevelSummary?): Boolean = level == null || name.trim() != level.name || !sameGrantSettings(serializedRules, level.rules)
internal fun sourceAllowed(boundary: AccessSourceBoundary, id: String): Boolean = when (boundary.mode) {
    AccessSourceMode.ALL -> true
    AccessSourceMode.ALLOWLIST -> id in boundary.sourceIds
    AccessSourceMode.DENYLIST -> id !in boundary.sourceIds
}
/** The accounts a search shows; a blank search shows every account. */
internal fun visibleAccounts(sources: List<AccessSourceInstance>, query: String): List<AccessSourceInstance> =
    query.trim().let { search -> sources.filter { search.isEmpty() || it.name.contains(search, true) || it.id.contains(search, true) } }
/** A bulk choice reaches only the [visible] accounts. An unavailable account can be cleared, never selected. */
internal fun AccessSourceSelectionState.settingAll(visible: List<AccessSourceInstance>, allowed: Boolean): AccessSourceSelectionState =
    visible.filter { (it.available || !allowed) && allows(it.id) != allowed }.fold(this) { value, source -> value.setAllowed(source.id, allowed) }
internal fun AccessSourceInstance.accountLabel(displayName: String = name): String? {
    val account = id.substringAfter(':', "").takeIf { it.isNotBlank() } ?: return null
    fun normalized(value: String) = value.filter(Char::isLetterOrDigit).lowercase()
    if (normalized(displayName).contains(normalized(account))) return null
    val friendly = name.takeIf { it.startsWith(displayName) }?.removePrefix(displayName)?.trim(' ', '·', ':', '—', '-', '(', ')')
    return friendly?.takeIf { it.isNotBlank() } ?: account
}
/** An account's content under one capability, in a line: "All content", "Share matching content · 3 items". */
internal fun scopePolicySummary(policy: SourceFilter?): String {
    if (policy == null) return ALL_CONTENT
    if (!policy.editable) return SAVED_FILTER
    val refs = policy.rules.single().match
    return "${scopePolicyActionLabel(policy)} · ${accessCount(refs.size.toLong())} ${if (refs.size == 1) "item" else "items"}"
}
/** What a filter does with its matches, as a short pill label. */
internal fun scopePolicyActionLabel(policy: SourceFilter): String = when (policy.rules.singleOrNull()?.action.takeIf { policy.editable }) {
    "share" -> "Share matching content"
    "hide" -> "Hide matching content"
    else -> SAVED_FILTER
}
/** What an account without a filter shares. */
internal const val ALL_CONTENT = "All content"
/** What stands for a saved filter this editor cannot express. */
internal const val SAVED_FILTER = "Saved filter"
/** The line under a saved item that is shown without its name, or that names something with no list to look it up in. */
internal const val NAME_UNAVAILABLE = "Name unavailable"
/** The line under a saved item the account's list no longer holds. */
internal const val NO_LONGER_IN_ACCOUNT = "No longer in this account"
/** The line under a saved item the account's list does not hold, by the gateway's [reason]. */
internal fun missingEntryNote(reason: String?): String = if (reason == FilterPreviewItem.NOT_IN_LIST) NO_LONGER_IN_ACCOUNT else NAME_UNAVAILABLE
/** A field's name as its tab says it: "Labels". */
internal val FilterEditorField.title: String get() = noun.many.replaceFirstChar { it.uppercase() }
/**
 * What a field's search says it looks through. A search reaches every level of a tree, so a tree whose levels have
 * names of their own names each, from the deepest up: "Search repositories and owners". Any other field names its
 * items: "Search labels".
 */
internal val FilterEditorField.searchPrompt: String get() {
    val names = levels.orEmpty().asReversed().map { it.many }.distinct()
    return "Search " + if (names.size > 1) names.joinToString(" and ") else noun.many
}
/**
 * What a field calls an item [depth] levels down its tree. A field that names its levels has a word for each, the last
 * standing for every deeper level; null for any other field and for an item whose depth is not known.
 */
internal fun FilterEditorField.levelNoun(depth: Int?): FilterNoun? {
    val named = levels?.takeIf { it.isNotEmpty() } ?: return null
    return depth?.takeIf { it >= 0 }?.let { named[minOf(it, named.lastIndex)] }
}
/** What stands for a whole device in a per-device field. */
internal val DEVICE_NOUN = FilterNoun("device", "devices")
/**
 * The singular type of an entry ("Chat", "Person", "Folder", "Device"), by its level where its field names the levels of
 * its tree; null for an item while the account's fields are not known.
 */
internal fun filterEntryCaption(ref: FilterRef, field: FilterEditorField?, depth: Int? = null): String? = when {
    ref.isDevice -> DEVICE_NOUN.one
    field != null -> (field.levelNoun(depth) ?: field.noun).one
    ref.isPerson -> "person"
    else -> null
}?.replaceFirstChar { it.uppercase() }
/** What a saved entry is shown by when its name cannot be loaded: "Saved chat selection". */
internal fun savedSelectionName(field: FilterEditorField?): String = field?.let { "Saved ${it.noun.one} selection" } ?: "Saved selection"
/** The top of a field's tree, which [showDeviceLevel] makes the account's devices: "All folders", "All devices". */
internal fun FilterEditorField.rootLabel(showDeviceLevel: Boolean): String =
    "All " + if (showDeviceLevel && scope == "device") DEVICE_NOUN.many else (levelNoun(0) ?: noun).many
/** The tone of the pill that states an account's content: neutral for all of it, accent for a share filter, danger for a hide filter. */
internal fun scopePolicyTone(policy: SourceFilter?): AccessPillTone = when {
    policy == null || !policy.editable || policy.rules.single().match.isEmpty() -> AccessPillTone.NEUTRAL
    policy.rules.single().action == "share" -> AccessPillTone.ACCENT
    else -> AccessPillTone.DANGER
}
internal fun ruleDataSummary(rule: AccessGrantRule, overview: AccessOverview): String {
    val chosen = accountIds(overview, listOf(rule)).count { sourceAllowed(rule.sources, it) }
    val filtered = rule.scopePolicies.count { sourceAllowed(rule.sources, it.sourceId) }
    return "$chosen ${if (chosen == 1) "account" else "accounts"} selected" + if (filtered > 0) " · $filtered filtered" else if (chosen > 0) " · all content" else ""
}
internal fun newSourcesSummary(boundary: AccessSourceBoundary): String = if (boundary.mode.admitsNewSources) "Automatic" else "Blocked"
internal fun releaseSummary(rule: AccessGrantRule?, overview: AccessOverview): String = when {
    rule == null -> NOT_GRANTED
    rule.release?.mode == AccessAnswerReleaseMode.UNREVIEWED -> "No privacy review"
    else -> "Privacy review · ${overview.policyFamilies.firstOrNull { it.id == rule.release?.policyFamilyId }?.name ?: "Saved policy unavailable"}"
}

/**
 * Why Answer cannot keep watches as drawn. A connection learns what a watch saw only by asking Answer, and a watch's
 * evidence cannot be narrowed to selected sources or filtered, so watches need Answer over every source without
 * filters. The gateway refuses the same combination.
 */
internal const val WATCHES_NEED_ANSWER_MESSAGE =
    "Allow all current and future sources without filters for Answer, or choose No watches."

/** One way of approving the watches Answer's connections create, as the Watches step offers it. */
data class AccessWatchApprovalOption(val value: AccessWatchApproval, @StringRes val titleRes: Int, @StringRes val detailRes: Int) {
    val title: String @Composable get() = stringResource(titleRes)
    val detail: String @Composable get() = stringResource(detailRes)
}

/** The grant choices in the same order as the portal. */
internal val WATCH_APPROVAL_OPTIONS = listOf(
    AccessWatchApprovalOption(AccessWatchApproval.OFF, R.string.access_flow_watch_approval_off, R.string.access_flow_watch_approval_off_detail),
    AccessWatchApprovalOption(AccessWatchApproval.POLICY, R.string.access_flow_watch_approval_policy, R.string.access_flow_watch_approval_policy_detail),
    AccessWatchApprovalOption(AccessWatchApproval.ASK, R.string.access_flow_watch_approval_ask, R.string.access_flow_watch_approval_ask_detail),
)

/** Who approves the watches this level permits. */
internal fun watchesReviewSummary(watches: AccessWatchApproval): String = when (watches) {
    AccessWatchApproval.OFF -> "No watches"
    AccessWatchApproval.POLICY -> "Keeps watches your privacy policy allows."
    AccessWatchApproval.ASK -> "Keeps watches you approve."
}
/** One way Answer's connections may ask for an approval inside the agent's app, as its decision offers it. */
data class AccessMcpElicitationOption(val value: AccessMcpElicitation, @StringRes val titleRes: Int, @StringRes val detailRes: Int) {
    val title: String @Composable get() = stringResource(titleRes)
    val detail: String @Composable get() = stringResource(detailRes)
}

/** The choices in the portal's order, the default first. */
internal val MCP_ELICITATION_OPTIONS = listOf(
    AccessMcpElicitationOption(AccessMcpElicitation.FORM, R.string.access_flow_elicitation_form, R.string.access_flow_elicitation_form_detail),
    AccessMcpElicitationOption(AccessMcpElicitation.LINK, R.string.access_flow_elicitation_link, R.string.access_flow_elicitation_link_detail),
    AccessMcpElicitationOption(AccessMcpElicitation.DISABLED, R.string.access_flow_elicitation_disabled, R.string.access_flow_elicitation_disabled_detail),
)

/** Where this level's approvals are decided, in one line. */
internal fun mcpElicitationSummary(mode: AccessMcpElicitation): String = when (mode) {
    AccessMcpElicitation.FORM -> "Approve in the agent's app"
    AccessMcpElicitation.LINK -> "Approve on an Omnesis page the agent links to"
    AccessMcpElicitation.DISABLED -> "Approve in Omnesis only"
}
internal const val MCP_ELICITATION_TITLE = "MCP elicitation"
internal val DIRECT_SAME_AS_ANSWER_LABEL: String @Composable get() = stringResource(R.string.access_flow_direct_same_as_answer)
internal val DIRECT_OWN_LIST_LABEL: String @Composable get() = stringResource(R.string.access_flow_direct_own_list)

/** Which of Answer, Direct and Notes a level allows, as its capability pills show them. */
internal data class AccessCapabilityHoldings(val answer: Boolean, val direct: Boolean, val notes: Boolean) {
    fun holds(capability: AccessCapability): Boolean = when (capability) {
        AccessCapability.ANSWER -> answer
        AccessCapability.DIRECT -> direct
        AccessCapability.NOTES -> notes
    }
    /** What the pills read out as one: "Answer and Direct allowed, Notes not allowed". */
    val description: String get() {
        fun names(capabilities: List<AccessCapability>) = capabilities.map { it.title }.let { if (it.size < 2) it.joinToString() else it.dropLast(1).joinToString() + " and " + it.last() }
        val (allowed, withheld) = ACCESS_CAPABILITIES.partition { holds(it) }
        return listOfNotNull(
            names(allowed).takeIf { allowed.isNotEmpty() }?.let { "$it allowed" },
            names(withheld).takeIf { withheld.isNotEmpty() }?.let { "$it not allowed" },
        ).joinToString(", ")
    }
    companion object {
        fun of(rules: List<AccessGrantRule>): AccessCapabilityHoldings = AccessCapabilityHoldings(
            rules.any { it.capability == AccessCapability.ANSWER }, rules.any { it.capability == AccessCapability.DIRECT }, rules.any { it.capability == AccessCapability.NOTES })
    }
}

/**
 * One decision of an access level, with what it holds in a line or two. A decision of [capabilities] is shown as
 * their pills, and its [value] is what the pills read out.
 */
internal data class AccessDecision(val page: AccessLevelPage, val title: String, val value: String, val capabilities: AccessCapabilityHoldings? = null)

/**
 * Every decision a set of rules holds, in the order the level page lists them. [linked] is a level whose
 * Direct uses Answer's sources, which states that once and not as a second list.
 */
internal fun levelDecisions(name: String, rules: List<AccessGrantRule>, overview: AccessOverview, linked: Boolean = false, showWatches: Boolean = false): List<AccessDecision> = buildList {
    add(AccessDecision(AccessLevelPage.NAME, "Name", name))
    val holdings = AccessCapabilityHoldings.of(rules)
    add(AccessDecision(AccessLevelPage.PERMISSIONS, "Permissions", holdings.description, holdings))
    val answer = rules.firstOrNull { it.capability == AccessCapability.ANSWER }
    val direct = rules.firstOrNull { it.capability == AccessCapability.DIRECT }
    answer?.let { add(AccessDecision(AccessLevelPage.ANSWER_DATA, "Answer data", ruleDataSummary(it, overview))) }
    direct?.let { add(AccessDecision(AccessLevelPage.DIRECT_DATA, "Direct data", if (linked) "Same sources and filters as Answer" else ruleDataSummary(it, overview))) }
    val reading = listOfNotNull(answer, direct)
    // A linked Direct follows Answer's choice, which is stated for both as it is for separate lists.
    if (reading.isNotEmpty()) add(AccessDecision(AccessLevelPage.FUTURE, "New sources",
        (if (linked && direct != null) listOf(AccessCapability.ANSWER to reading.first().sources, AccessCapability.DIRECT to reading.first().sources) else reading.map { it.capability to it.sources })
            .joinToString(" / ") { (capability, sources) -> "${capability.title}: ${newSourcesSummary(sources)}" }))
    answer?.let { add(AccessDecision(AccessLevelPage.RELEASE, "Answer release", releaseSummary(it, overview))) }
    if (answer != null && (showWatches || answer.watches != AccessWatchApproval.OFF)) {
        add(AccessDecision(AccessLevelPage.WATCHES, "Watches", watchesReviewSummary(answer.watches)))
    }
    answer?.let { add(AccessDecision(AccessLevelPage.ELICITATION, MCP_ELICITATION_TITLE, mcpElicitationSummary(it.mcpElicitationMode))) }
}

/** Whether the draft's Direct uses Answer's sources and filters, now and after later edits of Answer. */
internal val AccessLevelDraft.directLinked: Boolean get() = directSameAsAnswer && rule(AccessCapability.ANSWER) != null && rule(AccessCapability.DIRECT) != null

/** One decision an edit changed, with what it held before and holds after; a change of permissions also as their pills. */
internal data class AccessLevelChange(
    val page: AccessLevelPage, val title: String, val before: String, val after: String,
    val beforeCapabilities: AccessCapabilityHoldings? = null, val afterCapabilities: AccessCapabilityHoldings? = null,
)

/** The level as saved when this draft opened it; null for a new level. */
internal fun AccessLevelDraft.savedLevel(overview: AccessOverview): AccessLevelSummary? = originalLevel ?: overview.levels.firstOrNull { it.id == id }

/** Whether a set of rules gives Direct exactly Answer's sources and filters, so a level page states them once. */
internal fun directLinkedIn(rules: List<AccessGrantRule>): Boolean {
    val answer = rules.firstOrNull { it.capability == AccessCapability.ANSWER } ?: return false
    val direct = rules.firstOrNull { it.capability == AccessCapability.DIRECT } ?: return false
    return directSameAsAnswer(answer, direct)
}

/** One account whose share of a capability an edit changes. */
internal data class AccountChange(val sourceId: String, val before: AccountShare, val after: AccountShare)

/**
 * The accounts whose share of [capability] the draft changes: connected accounts in the overview's order,
 * then accounts only the rules still name. An account that neither side reads is unchanged, whether the
 * capability is off or the account is not selected.
 */
internal fun AccessLevelDraft.changedAccounts(capability: AccessCapability, overview: AccessOverview): List<AccountChange> {
    val old = savedLevel(overview)?.rules?.firstOrNull { it.capability == capability }
    val new = serializedRules.firstOrNull { it.capability == capability }
    return accountIds(overview, listOfNotNull(old, new)).map { AccountChange(it, AccountShare.of(old, it), AccountShare.of(new, it)) }.filterNot { it.before.sameAs(it.after) }
}

/**
 * The decisions an edit changed, in the level page's order. A data decision changed when an account's
 * share changed, the release when the saved release did, and any other when its value did. A decision the edit
 * removes or adds reads "Not granted" on the side that lacks it. Values are compared as saved and stated as the level
 * page states them.
 */
internal fun AccessLevelDraft.changes(overview: AccessOverview): List<AccessLevelChange> {
    val previous = savedLevel(overview) ?: return emptyList()
    val before = levelDecisions(previous.name, previous.rules, overview)
    val after = levelDecisions(name.trim(), serializedRules, overview)
    // A deliberate switch to or from Off should read "No watches" on the appropriate side.
    val stated = levelDecisions(previous.name, previous.rules, overview, directLinkedIn(previous.rules), showWatches = true) to
        levelDecisions(name.trim(), serializedRules, overview, directLinked, showWatches = true)
    val oldAnswer = previous.rules.firstOrNull { it.capability == AccessCapability.ANSWER }
    val newAnswer = rule(AccessCapability.ANSWER)
    return (before + after).map { it.page }.distinct().sortedBy { it.ordinal }.mapNotNull { page ->
        // Two policies can share a name, so the release is compared as saved and not as stated. How approvals are
        // offered changes only on an Answer held before and after; granting or withdrawing Answer is a permission change.
        val changed = page.capability()?.let { changedAccounts(it, overview).isNotEmpty() }
            ?: if (page == AccessLevelPage.ELICITATION) oldAnswer != null && newAnswer != null && oldAnswer.mcpElicitationMode != newAnswer.mcpElicitationMode
            else if (page == AccessLevelPage.RELEASE) previous.rules.firstOrNull { it.capability == AccessCapability.ANSWER }
                .let { it?.release != rule(AccessCapability.ANSWER)?.release }
            else before.firstOrNull { it.page == page }?.value != after.firstOrNull { it.page == page }?.value
        if (!changed) return@mapNotNull null
        val old = stated.first.firstOrNull { it.page == page }
        val new = stated.second.firstOrNull { it.page == page }
        AccessLevelChange(page, (new ?: old)!!.title, old?.value ?: NOT_GRANTED, new?.value ?: NOT_GRANTED, old?.capabilities, new?.capabilities)
    }
}

/**
 * The decisions the saved level held and the edit leaves as they were, as the rows of a review's "Unchanged"
 * block, stated as the level page states them. A decision a newly granted capability brings is never unchanged.
 */
internal fun AccessLevelDraft.unchangedDecisions(overview: AccessOverview): List<AccessDecision> {
    val changed = changes(overview).mapTo(mutableSetOf()) { it.page }
    val held = savedLevel(overview)?.let { level -> levelDecisions(level.name, level.rules, overview).mapTo(mutableSetOf()) { it.page } }
    return levelDecisions(name.trim(), serializedRules, overview, directLinked).filter { it.page !in changed && (held == null || it.page in held) }
}

internal val ACCESS_LEVEL_NAME_LABEL: String @Composable get() = stringResource(R.string.access_flow_level_name_label)
internal const val NO_LEVEL_NAME_MESSAGE = "Enter a name for this access level."
/** What a connection or access level name longer than the gateway accepts says. */
internal const val NAME_TOO_LONG_MESSAGE = "Use at most $MAX_ACCESS_NAME_LENGTH characters."
/** What a level name another live level already has says, whether this app or the gateway noticed. */
internal const val LEVEL_NAME_TAKEN_MESSAGE = "An access level already uses this name. Choose another."

/**
 * Why the level's name cannot be used: it is empty, longer than the gateway accepts, or already the name of another
 * live level in [overview], compared trimmed and regardless of case as the gateway compares it. The gateway's own
 * `level-name-taken` refusal covers a level created since [overview] was read.
 */
internal fun AccessLevelDraft.nameError(overview: AccessOverview): String? = when {
    name.isBlank() -> NO_LEVEL_NAME_MESSAGE
    name.trim().length > MAX_ACCESS_NAME_LENGTH -> NAME_TOO_LONG_MESSAGE
    overview.levels.any { it.id != id && it.name.trim().equals(name.trim(), ignoreCase = true) } -> LEVEL_NAME_TAKEN_MESSAGE
    else -> null
}

/**
 * Who uses an access level. The counts are the gateway's; [connections] names the live connections the
 * overview lists on the level, and [integrations] the paired devices that ask it for answers.
 */
internal data class AccessLevelUsers(val connectionCount: Int, val connections: List<String>, val integrations: List<String>) {
    val integrationCount: Int get() = integrations.size
    val inUse: Boolean get() = connectionCount > 0 || integrationCount > 0
    /** What must happen before the level can be deleted; null when nothing uses it. */
    val deletionBlocker: String? get() = when {
        !inUse -> null
        integrationCount == 0 -> "Move or remove its connections first."
        connectionCount == 0 -> "Move its integrations to another access level first."
        else -> ACCESS_LEVEL_IN_USE_HINT
    }
}
internal fun AccessLevelSummary.users(overview: AccessOverview): AccessLevelUsers = AccessLevelUsers(
    connectionCount,
    overview.principals.filter { it.revokedAt == null }.flatMap { principal ->
        principal.grants.filter { it.revokedAt == null && it.levelId == id }.map { principal.name }
    }.sortedWith(String.CASE_INSENSITIVE_ORDER),
    devices.map { it.name },
)
