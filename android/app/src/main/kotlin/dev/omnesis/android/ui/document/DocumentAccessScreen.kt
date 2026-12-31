// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.AccessCapability
import dev.omnesis.android.transport.dto.AuditLevel
import dev.omnesis.android.transport.dto.AuditVerdict
import dev.omnesis.android.transport.dto.DocumentAccessAudit
import dev.omnesis.android.ui.access.AccessAccountLine
import dev.omnesis.android.ui.access.AccessAccountName
import dev.omnesis.android.ui.access.AccessCapabilityPill
import dev.omnesis.android.ui.access.AccessConnectionName
import dev.omnesis.android.ui.access.AccessGap
import dev.omnesis.android.ui.access.AccessQuestionHeader
import dev.omnesis.android.ui.access.AccessRow
import dev.omnesis.android.ui.access.AccessSectionHeading
import dev.omnesis.android.ui.access.AccessTextAction
import dev.omnesis.android.ui.access.AccessTopBar
import dev.omnesis.android.ui.access.AccessType
import dev.omnesis.android.ui.access.AccessUi
import dev.omnesis.android.ui.access.accessManagementError
import dev.omnesis.android.ui.access.title
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.PageUnavailable
import dev.omnesis.android.ui.common.PageUnavailableView
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The verdict code of a capability the level does not grant, whose pill is then drawn muted. */
private const val PERMISSION_NOT_GRANTED = "permission-not-granted"

/** Backs [DocumentAccessScreen]: the owner's `GET /admin/documents/:id/access`, and the icon of the document's source. */
@HiltViewModel
class DocumentAccessViewModel @Inject constructor(
    private val session: SessionManager,
    private val catalog: SourceCatalog,
    savedStateHandle: SavedStateHandle,
) : ViewModel() {
    private val documentId: String = checkNotNull(savedStateHandle["id"]) { "missing document id" }
    private val _state = MutableStateFlow<Loadable<DocumentAccessAudit>>(Loadable.Loading)
    val state = _state.asStateFlow()
    private var generation = 0L

    init {
        load()
    }

    fun load() {
        val requestGeneration = ++generation
        _state.value = Loadable.Loading
        viewModelScope.launch {
            val result = runCatching { session.requireSession().admin.documentAccess(documentId) }
            if (requestGeneration != generation) return@launch
            _state.value = result.fold({ Loadable.Content(it) }, { Loadable.Error(it) })
        }
    }

    fun iconFor(sourceId: String): SourceIconModel = catalog.iconModel(sourceId)
}

/** "Who can read this?" for one document: every access level, with whether its Answer and Direct can read it, and why. */
@Composable
fun DocumentAccessScreen(onBack: () -> Unit, vm: DocumentAccessViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    DocumentAccessContent(state, iconFor = vm::iconFor, onBack = onBack, onRetry = vm::load)
}

/**
 * The page itself, stateless: the question, the document and its source, the gateway's two notes, then one section per
 * access level in the gateway's order, each naming its agents and giving one verdict row for Answer and one for Direct.
 */
@Composable
fun DocumentAccessContent(
    state: Loadable<DocumentAccessAudit>,
    iconFor: (String) -> SourceIconModel,
    onBack: () -> Unit,
    onRetry: () -> Unit,
) {
    val colors = AccessUi.colors
    Column(Modifier.fillMaxSize().background(colors.background)) {
        AccessTopBar("", stringResource(R.string.access_action_back), onBack)
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(horizontal = AccessUi.Inset).padding(top = 12.dp, bottom = 24.dp).navigationBarsPadding(),
        ) {
            val audit = (state as? Loadable.Content)?.value
            AccessQuestionHeader(
                stringResource(R.string.document_access_title),
                subtitle = audit?.title,
                account = audit?.let { { AccessAccountLine(it.accountName(), iconFor(it.sourceId)) } },
            )
            AccessGap(AccessUi.ContentGap)
            when (state) {
                Loadable.Loading -> LoadingRows(style = LoadingStyle.Cards, label = stringResource(R.string.document_access_checking))
                is Loadable.Error -> {
                    // A gateway refusal says what to do; anything else is a page that could not be read.
                    val failure = state.throwable
                    val unavailable = PageUnavailable.readingDocumentAccess(failure)
                    if (unavailable != null) {
                        PageUnavailableView(unavailable, onBack)
                    } else {
                        Text(if (failure is GatewayException) accessManagementError(failure, reading = true) else stringResource(R.string.document_access_unreadable), style = AccessType.Subtitle, color = colors.secondary)
                        AccessTextAction(stringResource(R.string.access_action_try_again), onClick = onRetry)
                    }
                }
                is Loadable.Content -> AuditBody(state.value)
            }
        }
    }
}

@Composable
private fun AuditBody(audit: DocumentAccessAudit) {
    val colors = AccessUi.colors
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(audit.notes.answer, style = AccessType.Small, color = colors.secondary)
        Text(audit.notes.owner, style = AccessType.Small, color = colors.secondary)
    }
    if (audit.levels.isEmpty()) {
        AccessGap(AccessUi.SectionGap)
        Text(stringResource(R.string.document_access_no_levels), style = AccessType.Subtitle, color = colors.secondary)
    }
    audit.levels.forEach { level ->
        AccessGap(AccessUi.SectionGap)
        AuditLevelSection(level)
    }
}

/** One access level: its name, the agents on it, and its Answer and Direct verdicts. */
@Composable
private fun AuditLevelSection(level: AuditLevel) {
    val colors = AccessUi.colors
    AccessSectionHeading(level.name)
    AccessGap(10.dp)
    if (level.agents.isEmpty()) Text(stringResource(R.string.document_access_no_connections), style = AccessType.RowSecondary, color = colors.muted)
    else Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        level.agents.forEach { AccessConnectionName(it.name, integration = it.integration) }
    }
    AccessGap(6.dp)
    AuditVerdictRow(AccessCapability.ANSWER, level.answer, last = false)
    AuditVerdictRow(AccessCapability.DIRECT, level.direct, last = true)
}

/**
 * One capability's verdict: its pill (muted only when the level does not grant it), then "Can read" with a tick or
 * "Can't read" with a cross, and the gateway's reason in grey underneath. Readability is in the mark and its words.
 */
@Composable
private fun AuditVerdictRow(capability: AccessCapability, verdict: AuditVerdict, last: Boolean) {
    val colors = AccessUi.colors
    val mark = stringResource(if (verdict.readable) R.string.document_access_can_read else R.string.document_access_cannot_read)
    val description = stringResource(R.string.document_access_verdict_description, capability.title, mark, verdict.text)
    AccessRow(Modifier.clearAndSetSemantics { contentDescription = description }, last = last, alignment = Alignment.Top) {
        Box(Modifier.width(76.dp).padding(top = 1.dp)) { AccessCapabilityPill(capability, held = verdict.code != PERMISSION_NOT_GRANTED) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(if (verdict.readable) Icons.Filled.Check else Icons.Filled.Close, contentDescription = null,
                    tint = if (verdict.readable) colors.success else colors.secondary, modifier = Modifier.size(16.dp))
                Text(mark, style = AccessType.RowSecondary.copy(fontWeight = FontWeight.SemiBold), color = if (verdict.readable) colors.success else colors.primary)
            }
            Text(verdict.text, style = AccessType.RowSecondary, color = colors.secondary)
        }
    }
}

/** The audit's account line, in the gateway's words: the source's name, then the account's label. */
internal fun DocumentAccessAudit.accountName(): AccessAccountName =
    AccessAccountName(sourceName, accountLabel?.takeIf { it.isNotBlank() })
