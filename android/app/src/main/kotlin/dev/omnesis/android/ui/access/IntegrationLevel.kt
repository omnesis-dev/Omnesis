// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.*
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.dto.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** An integration whose access level is being chosen. A revoked one can only be taken off its level. */
internal data class IntegrationLevelTarget(val deviceId: String, val name: String, val levelId: String?, val onlyRemoves: Boolean = false)

internal data class IntegrationLevelState(
    val target: IntegrationLevelTarget,
    /** Null until the levels are read. */
    val overview: AccessOverview? = null,
    val selected: String? = target.levelId,
    val saving: Boolean = false,
    val saved: Boolean = false,
    val problem: AccessWords? = null,
) {
    val offered: List<AccessLevelSummary>
        get() = overview?.let(::levelsForIntegrations).orEmpty().filter { !target.onlyRemoves || it.id == target.levelId }

    /** Its level is gone or lost Answer, so that its questions are refused whatever its card says. */
    val levelLost: Boolean get() = overview != null && target.levelId != null && offered.none { it.id == target.levelId }
    val canSave: Boolean get() = overview != null && !saving && selected != target.levelId
}

@HiltViewModel
internal class IntegrationLevelViewModel(private val gateway: () -> AccessOwnerSession?) : ViewModel() {
    @Inject constructor(session: SessionManager, browser: StepUpBrowser) : this(session.accessOwner(browser))

    private val mutable = MutableStateFlow<IntegrationLevelState?>(null)
    val state = mutable.asStateFlow()

    fun open(target: IntegrationLevelTarget) {
        mutable.value = IntegrationLevelState(target)
        viewModelScope.launch { load(target) }
    }

    fun close() { mutable.value = null }

    fun select(levelId: String?) = mutable.update { if (it?.saving == false) it.copy(selected = levelId, problem = null) else it }

    private fun change(target: IntegrationLevelTarget, edit: (IntegrationLevelState) -> IntegrationLevelState) =
        mutable.update { if (it?.target == target) edit(it) else it }

    private suspend fun load(target: IntegrationLevelTarget) {
        val owner = gateway() ?: return
        try {
            val overview = owner.admin.accessOverview()
            if (owner.isCurrent()) change(target) { it.copy(overview = overview) }
        } catch (error: CancellationException) { throw error }
        catch (error: Exception) { change(target) { it.copy(problem = it.problem ?: accessActionFailure(error, R.string.access_integration_levels_failed)) } }
    }

    fun save() {
        val open = mutable.value?.takeIf { it.canSave } ?: return
        val owner = gateway() ?: return
        change(open.target) { it.copy(saving = true, problem = null) }
        viewModelScope.launch {
            try {
                owner.admin.connections.setIntegrationLevel(open.target.deviceId, open.offered.firstOrNull { it.id == open.selected }, owner.confirm)
                change(open.target) { it.copy(saving = false, saved = true) }
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) {
                change(open.target) { it.copy(saving = false, problem = accessActionFailure(error, R.string.access_integration_level_failed, INTEGRATION_REFUSALS)) }
                load(open.target)
            }
        }
    }
}

/** Chooses the access level [target]'s questions are answered under, over whatever opened it. */
@Composable
internal fun IntegrationLevelDialog(target: IntegrationLevelTarget, onClose: () -> Unit, onSaved: () -> Unit, vm: IntegrationLevelViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(vm, target) { vm.open(target) }
    LaunchedEffect(state?.saved) { if (state?.saved == true) { vm.close(); onSaved(); onClose() } }
    val leave = { if (state?.saving != true) { vm.close(); onClose() } }
    AccessFullscreenDialog(onDismissRequest = leave) {
        BackHandler(onBack = leave)
        IntegrationLevelContent(state ?: IntegrationLevelState(target), vm::select, vm::save, leave)
    }
}

@Composable
internal fun IntegrationLevelContent(state: IntegrationLevelState, select: (String?) -> Unit, save: () -> Unit, close: () -> Unit) {
    AccessTaskScaffold(
        title = state.target.name, question = stringResource(R.string.access_connect_level_heading), subtitle = stringResource(R.string.access_integration_explanation),
        primary = stringResource(if (state.saving) R.string.access_state_saving else R.string.access_action_save), enabled = state.canSave, onPrimary = save,
        leading = stringResource(R.string.access_action_cancel), onLeading = close, busy = state.saving,
    ) {
        if (state.overview == null) {
            if (state.problem == null) LoadingRows(style = LoadingStyle.Cards, label = stringResource(R.string.access_state_loading))
        } else {
            if (state.levelLost) { AccessNotice(stringResource(R.string.access_integration_level_lost), error = true); AccessGap(16.dp) }
            AccessOptions {
                state.offered.forEach { AccessLevelChoice(it, state.selected == it.id, enabled = !state.saving) { select(it.id) } }
                AccessChoice(stringResource(R.string.access_integration_no_level), null, state.selected == null, enabled = !state.saving) { select(null) }
            }
        }
        state.problem?.let { AccessGap(12.dp); AccessProblem(it.text()) }
    }
}
