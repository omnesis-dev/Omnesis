// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.ui.access.connectionCountText
import android.icu.text.ListFormatter
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.PrivacyPolicyFamilySummary
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.PullToRefresh
import dev.omnesis.android.ui.common.RereadWhileShown
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScaffold
import dev.omnesis.android.ui.settings.gateway.GroupedColumn
import dev.omnesis.android.ui.settings.gateway.NoteRow
import java.util.Locale
import javax.inject.Inject
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** One live policy family, as the list presents it. [name] is null for a family with no name. */
data class PolicyFamilyRow(
    val id: String,
    val name: String?,
    val isDefault: Boolean,
    /** Whether anything is reviewed under it, as the policy's own summary says. */
    val inUse: Boolean = false,
    /** What uses it, once who may read what could be read. */
    val access: PrivacyPolicyAffectedAccess? = null,
)

/**
 * [loading] is a read with nothing cached to show meanwhile; [refreshing] is a pull with
 * cached rows underneath. An [error] beside cached rows is a failed refresh: the rows stay
 * and the failure is a banner, not a blank page.
 */
data class PoliciesListUiState(
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val policies: List<PolicyFamilyRow> = emptyList(),
    val error: Throwable? = null,
    val editability: PrivacyPolicyEditability = PrivacyPolicyEditability.UNKNOWN,
)

/**
 * The rows for the families the gateway listed. Archived families and families with no id
 * are left out, a repeated id keeps its first summary, the default comes first, and the
 * rest follow by name in a locale-independent order with the id as the tiebreak.
 */
internal fun policyFamilyRows(
    families: List<PrivacyPolicyFamilySummary>,
    defaultFamilyId: String?,
    overview: AccessOverview? = null,
): List<PolicyFamilyRow> {
    val defaultId = defaultFamilyId?.trim()?.takeIf { it.isNotEmpty() }
    return families
        .filter { it.archivedAt == null }
        .mapNotNull { family ->
            val id = family.id.trim().takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            PolicyFamilyRow(
                id = id,
                name = family.name.trim().takeIf { it.isNotEmpty() },
                isDefault = id == defaultId,
                inUse = family.affectedGrantIds.isNotEmpty(),
                access = overview?.let { PrivacyPolicyAffectedAccess.of(it, id) },
            )
        }
        .distinctBy { it.id }
        .sortedWith(
            compareBy<PolicyFamilyRow> { !it.isDefault }
                .thenBy { it.name.orEmpty().lowercase(Locale.ROOT) }
                .thenBy { it.id },
        )
}

/**
 * Which family the list marks as the default after a read of the access overview. A read
 * that succeeded is the truth, including one that names no default; a read that failed
 * leaves the last known marker in place, so a flaky overview does not make the mark flicker.
 */
internal fun defaultFamilyMarker(previous: String?, overview: Result<String?>): String? =
    overview.fold(onSuccess = { it }, onFailure = { previous })

/** What uses a policy: "Used by 2 access levels and 1 connection". */
@Composable
internal fun policyUse(policy: PolicyFamilyRow): String {
    val access = policy.access ?: return stringResource(if (policy.inUse) R.string.policy_in_use else R.string.policy_not_used)
    val levels = access.levels.size
    val users = listOfNotNull(
        when (levels) {
            0 -> null
            1 -> stringResource(R.string.policy_level_count_one)
            else -> stringResource(R.string.policy_level_count, levels.toString())
        },
        access.connections.size.takeIf { it > 0 }?.let { connectionCountText(it) },
    )
    if (users.isEmpty()) return stringResource(R.string.policy_not_used)
    return stringResource(R.string.policy_used_by, ListFormatter.getInstance(LocalConfiguration.current.locales[0]).format(users))
}

@HiltViewModel
class PoliciesListViewModel @Inject constructor(
    private val gateway: PrivacyPolicyGateway,
) : ViewModel() {
    private val _state = MutableStateFlow(PoliciesListUiState())
    val state = _state.asStateFlow()
    private var generation = 0L
    private var families: List<PrivacyPolicyFamilySummary> = emptyList()
    private var defaultFamilyId: String? = null
    private var overview: AccessOverview? = null

    /** A read the screen asks for on its own — on resume — which shows nothing over cached rows. */
    fun reload() = load(userInitiated = false)

    /** A read the operator asked for, shown as a refresh over the cached rows. */
    fun refresh() = load(userInitiated = true)

    /** Keeps the rows current while they are read. A read that fails says nothing: they were read a moment ago. */
    fun reread() {
        val shown = _state.value
        if (!shown.loading && !shown.refreshing && shown.policies.isNotEmpty()) load(userInitiated = false, quiet = true)
    }

    private fun load(userInitiated: Boolean, quiet: Boolean = false) {
        val request = ++generation
        val current = _state.value
        if (!quiet) _state.value = current.copy(
            loading = current.policies.isEmpty(),
            refreshing = userInitiated && current.policies.isNotEmpty(),
            error = null,
        )
        viewModelScope.launch {
            val allowed = async { gateway.editability() }
            val (listed, access) = coroutineScope {
                val listed = async { attempt { gateway.families() } }
                val access = async { attempt { gateway.overview() } }
                listed.await() to access.await()
            }
            if (request != generation) return@launch
            defaultFamilyId = defaultFamilyMarker(defaultFamilyId, access.map { it.defaultPolicyFamilyId })
            overview = access.getOrNull() ?: overview
            listed.fold(
                onSuccess = {
                    families = it
                    _state.value = _state.value.copy(
                        loading = false,
                        refreshing = false,
                        policies = policyFamilyRows(families, defaultFamilyId, overview),
                        error = null,
                    )
                },
                onFailure = {
                    if (quiet) return@fold
                    _state.value = _state.value.copy(
                        loading = false,
                        refreshing = false,
                        policies = policyFamilyRows(families, defaultFamilyId, overview),
                        error = it,
                    )
                },
            )
            val editability = allowed.await()
            // An unanswered question does not take back what the gateway said before.
            if (editability != PrivacyPolicyEditability.UNKNOWN) _state.value = _state.value.copy(editability = editability)
        }
    }
}

/**
 * Every live policy family, under Settings beside the grants that name them.
 * A policy is a rule an answer is judged by, not an event that happened, which
 * is why it is not on the Privacy feed. It is re-read each time the screen resumes,
 * since a policy edited elsewhere while the phone was away would otherwise stay stale.
 */
@Composable
fun PoliciesListScreen(
    onBack: () -> Unit,
    onOpenPolicy: (familyId: String, name: String?) -> Unit,
    onOpenSettings: () -> Unit = {},
    vm: PoliciesListViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    var creating by rememberSaveable { mutableStateOf(false) }
    LifecycleResumeEffect(Unit) {
        vm.reload()
        onPauseOrDispose { }
    }
    RereadWhileShown(!creating) { vm.reread() }
    if (creating) {
        PrivacyPolicyCreateScreen(
            onClose = { creating = false },
            onCreated = { document, name ->
                creating = false
                document.familyId?.let { onOpenPolicy(it, document.familyName ?: name) } ?: vm.reload()
            },
        )
        return
    }
    PoliciesListContent(
        state = state,
        onBack = onBack,
        onOpenPolicy = onOpenPolicy,
        onRetry = vm::reload,
        onRefresh = vm::refresh,
        onCreate = { creating = true },
        onOpenSettings = onOpenSettings,
    )
}

@Composable
fun PoliciesListContent(
    state: PoliciesListUiState,
    onBack: () -> Unit,
    onOpenPolicy: (familyId: String, name: String?) -> Unit = { _, _ -> },
    onRetry: () -> Unit = {},
    onRefresh: () -> Unit = onRetry,
    onCreate: () -> Unit = {},
    onOpenSettings: () -> Unit = {},
) {
    GatewaySettingsScaffold(
        stringResource(R.string.settings_nav_policies),
        onBack,
        actions = {
            if (state.editability == PrivacyPolicyEditability.ALLOWED) {
                IconButton(onClick = onCreate) { Icon(Icons.Outlined.Add, stringResource(R.string.policy_new), tint = OmTheme.colors.accent) }
            }
        },
    ) { modifier ->
        when {
            state.loading && state.policies.isEmpty() -> LoadingView(modifier, style = LoadingStyle.Cards)
            state.error != null && state.policies.isEmpty() ->
                GatewayErrorView("load the privacy policies", state.error, onRetry = onRetry, onOpenSettings = onOpenSettings, modifier = modifier)
            else -> PullToRefresh(refreshing = state.refreshing, onRefresh = onRefresh, modifier = modifier) {
                GroupedColumn(Modifier.fillMaxSize()) { Policies(state, onOpenPolicy) }
            }
        }
    }
}

@Composable
private fun Policies(state: PoliciesListUiState, onOpenPolicy: (familyId: String, name: String?) -> Unit) {
    PageNote(stringResource(R.string.policies_intro))
    if (state.editability == PrivacyPolicyEditability.NEEDS_UPDATE) GroupedSection { NoteRow(stringResource(R.string.policy_needs_update)) }
    state.error?.let { RefreshFailedGroup(it) }
    GroupedSection {
        if (state.policies.isEmpty()) GroupedRow(stringResource(R.string.policies_empty_title), stringResource(R.string.policies_empty_body))
        state.policies.forEach { policy ->
            val use = policyUse(policy)
            LinkRow(
                policy.name ?: stringResource(R.string.policy_title),
                if (policy.isDefault) stringResource(R.string.policy_default) + " · " + use else use,
            ) { onOpenPolicy(policy.id, policy.name) }
        }
    }
}
