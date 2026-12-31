// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.PrivacyWatchInstructions
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchInstructionsChange
import dev.omnesis.android.transport.dto.WatchInstructionsDecision
import dev.omnesis.android.transport.dto.WatchInstructionsState
import dev.omnesis.android.transport.http.GatewayStepUpException
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.common.stepUpRefusal
import dev.omnesis.android.ui.privacy.PrivacySubscriptionResolutionBus
import dev.omnesis.android.ui.privacy.watchApprovalErrorMessage
import java.net.URLEncoder
import java.time.Instant
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/*
 * A change to what a connected app's watch does when it fires, at the top of the watch's page:
 * what firings do now beside what the agent asked for, and the owner's two answers. The portal
 * and the iOS app show the same decision in the same place. Until the owner approves, firings keep
 * using the current instructions; keeping them drops the change.
 */

/** Everything the card shows, apart from the fetch. */
data class WatchInstructionChangeUi(
    val state: WatchInstructionsState,
    /** Approving will ask for the owner's passkey on the gateway's page. */
    val stepUpRequired: Boolean = false,
    /** The gateway takes this app's decision; one without it decides only in its portal. */
    val decidable: Boolean = true,
    val deciding: WatchInstructionsDecision? = null,
    /** Why the last decision did not go through, or what changed meanwhile. */
    val message: WatchInstructionsNotice? = null,
    /** The decision the gateway just took, said once after it lands. */
    val decided: WatchInstructionsDecision? = null,
    /** The watch's page in the gateway's portal, offered where only the portal decides. */
    val portalUrl: String? = null,
    /** The instructions could not be read, so whether a change waits is not known. */
    val unread: Boolean = false,
) {
    /** Whether the card has anything to show. */
    val visible: Boolean get() = state.change != null || decided != null || message != null || unread

    /**
     * The card after a read. A decision names the change on screen by its id, so when another one waits now, or
     * none does, the card says so.
     */
    internal fun reading(loaded: WatchInstructionsState): WatchInstructionChangeUi {
        val shown = state.change?.id
        val latest = loaded.change?.id
        return copy(
            state = loaded,
            stepUpRequired = loaded.change?.stepUpRequired ?: false,
            unread = false,
            message = when {
                shown == latest -> message
                shown == null -> null
                latest == null -> WatchInstructionsNotice.AlreadyDecided
                else -> WatchInstructionsNotice.Superseded
            },
            decided = decided.takeIf { shown == latest || latest == null },
        )
    }
}

/** What the card says beside the change, put into words when it is shown. */
sealed interface WatchInstructionsNotice {
    /** The change the card showed no longer waits: it was decided elsewhere. */
    data object AlreadyDecided : WatchInstructionsNotice

    /** The agent asked for another change since; the card now shows that one. */
    data object Superseded : WatchInstructionsNotice

    /** The decision did not go through for no reason the owner can act on. */
    data object NotSaved : WatchInstructionsNotice

    /** The passkey guidance every privacy decision shares, already in words. */
    data class Guidance(val text: String) : WatchInstructionsNotice
}

/** How a decision on an instruction change ended. */
internal sealed interface WatchInstructionsDecisionOutcome {
    /** The gateway took it, or a re-read shows it was taken. */
    data class Decided(val state: WatchInstructionsState) : WatchInstructionsDecisionOutcome

    /** The change no longer waits as the owner read it; [latest] is what waits now. */
    data class Superseded(val latest: WatchInstructionsState?) : WatchInstructionsDecisionOutcome

    /** Nothing was decided; [latest] is the re-read, when it succeeded. */
    data class Failed(val error: Throwable, val latest: WatchInstructionsState?) : WatchInstructionsDecisionOutcome
}

/**
 * Decide a change, and re-read before reporting a failure: a lost response does not prove the
 * gateway refused, and an already-decided change must never be offered again as waiting.
 */
internal suspend fun decideWatchInstructionsAndReconcile(
    changeId: String,
    decide: suspend () -> WatchInstructionsState,
    reload: suspend () -> WatchInstructionsState,
): WatchInstructionsDecisionOutcome {
    try {
        return WatchInstructionsDecisionOutcome.Decided(decide())
    } catch (cancellation: CancellationException) {
        throw cancellation
    } catch (error: Throwable) {
        val latest = try {
            reload()
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Throwable) {
            null
        }
        if (error is GatewayException.NotFound) return WatchInstructionsDecisionOutcome.Superseded(latest)
        return when (latest?.change?.id) {
            null -> if (latest == null) {
                WatchInstructionsDecisionOutcome.Failed(error, null)
            } else {
                WatchInstructionsDecisionOutcome.Decided(latest)
            }
            changeId -> WatchInstructionsDecisionOutcome.Failed(error, latest)
            else -> WatchInstructionsDecisionOutcome.Superseded(latest)
        }
    }
}

/**
 * What a decision that did not go through says, or null when there is nothing to say: closing the
 * passkey page is the owner changing their mind.
 */
internal fun watchInstructionsFailure(error: Throwable): WatchInstructionsNotice? = when {
    error is GatewayStepUpException || stepUpRefusal(error) != null ->
        watchApprovalErrorMessage(error)?.let(WatchInstructionsNotice::Guidance)
    else -> WatchInstructionsNotice.NotSaved
}

/**
 * A plain 403: the gateway takes this decision only from its portal (one that predates the app's
 * decision, or a capability this build read wrong). The card turns read-only with the portal link.
 * A passkey refusal is a 403 too, and is not this.
 */
internal fun watchInstructionsDecidedOnlyInPortal(error: Throwable): Boolean =
    error is GatewayException.Forbidden && stepUpRefusal(error) == null

/**
 * The watch's page in the gateway's portal. The address carries no credential: the app's device
 * token is long-lived and administers the gateway, and a link opened in a browser lands in its
 * history and may be shared. The owner signs in to the portal as they normally do.
 */
internal fun watchPortalUrl(baseUrl: String, watchId: String): String {
    val encoded = URLEncoder.encode(watchId, "UTF-8").replace("+", "%20")
    return "${baseUrl.substringBefore('?').substringBefore('#').trimEnd('/')}/portal/watches/$encoded"
}

/**
 * Whether a gateway whose status says [capability] takes this app's decision; null is a status
 * not read yet, which offers the two answers: a gateway that decides only in its portal refuses the
 * decision with a plain 403, and the card then turns read-only.
 */
internal fun watchInstructionsDecidable(capability: Boolean?): Boolean = capability ?: true

/** The approve button's words: a passkey the gateway will ask for is named before the tap. */
@StringRes
internal fun watchInstructionsApproveLabel(stepUpRequired: Boolean): Int =
    if (stepUpRequired) {
        R.string.watch_instruction_change_approve_passkey
    } else {
        R.string.watch_instruction_change_approve
    }

/** Who asked, as the owner named the connection, or null when it carries no name. */
internal fun watchInstructionsAgentName(disclosure: WatchDisclosureDto?): String? =
    disclosure?.integrationName?.trim()?.takeIf { it.isNotEmpty() }

/** Who asked, for a title: the connection's name, or "the agent" when it has none. */
@Composable
internal fun watchInstructionsAgentLabel(name: String?): String =
    name ?: stringResource(R.string.watch_instruction_change_agent)

@Composable
private fun WatchInstructionsNotice.text(): String = when (this) {
    WatchInstructionsNotice.AlreadyDecided -> stringResource(R.string.watch_instruction_change_already_decided)
    WatchInstructionsNotice.Superseded -> stringResource(R.string.watch_instruction_change_superseded)
    WatchInstructionsNotice.NotSaved -> stringResource(R.string.watch_instruction_change_not_saved)
    is WatchInstructionsNotice.Guidance -> text
}

/**
 * Reads a watch's instructions and decides a change waiting on it. Absent instructions (a watch
 * no connected app keeps, or a gateway without them) leave the card empty and say nothing; ones that
 * could not be read say so.
 */
@HiltViewModel
class WatchInstructionChangeViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val session: SessionManager,
    private val stepUpBrowser: StepUpBrowser,
    private val resolutionBus: PrivacySubscriptionResolutionBus,
) : ViewModel() {
    private val watchId: String = checkNotNull(savedStateHandle["watchId"])

    /** The card as read and decided here; its `decidable` is false once the portal-only 403 came. */
    private val _state = MutableStateFlow<WatchInstructionChangeUi?>(null)

    /** The card as shown: a status that arrives after the page opened updates it. */
    val state: StateFlow<WatchInstructionChangeUi?> =
        combine(_state, session.watchInstructionsDecide) { ui, capability ->
            ui?.copy(decidable = ui.decidable && watchInstructionsDecidable(capability))
        }.stateIn(viewModelScope, SharingStarted.Eagerly, null)
    private var generation = 0L

    init {
        load()
    }

    fun load() {
        viewModelScope.launch { read() }
    }

    internal suspend fun read() {
        if (_state.value?.deciding != null) return
        val current = ++generation
        val gateway = session.session ?: return
        val loaded = try {
            gateway.watches.instructions(watchId)
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Throwable) {
            if (current != generation) return
            // Nothing to decide on a watch the gateway keeps no instructions for; any other failure
            // leaves the last answer standing.
            if (error is GatewayException.NotFound) {
                _state.value = null
            } else if (_state.value == null) {
                _state.value = WatchInstructionChangeUi(WatchInstructionsState(current = null, change = null), unread = true)
            }
            return
        }
        if (current != generation) return
        val portalUrl = runCatching { session.requireSession().pairing }.getOrNull()?.let { watchPortalUrl(it.url, watchId) }
        _state.value = (_state.value ?: WatchInstructionChangeUi(loaded)).reading(loaded).copy(portalUrl = portalUrl)
    }

    fun decide(decision: WatchInstructionsDecision) {
        if (state.value?.decidable != true) return
        val ui = _state.value ?: return
        val change = ui.state.change ?: return
        if (ui.deciding != null) return
        val gateway = session.session ?: return
        ++generation
        _state.value = ui.copy(deciding = decision, message = null, decided = null)
        viewModelScope.launch {
            val outcome = decideWatchInstructionsAndReconcile(
                changeId = change.id,
                decide = { gateway.watches.decideInstructions(watchId, change.id, decision, stepUpBrowser::confirm) },
                reload = { gateway.watches.instructions(watchId) },
            )
            val latest = _state.value ?: ui
            _state.value = when (outcome) {
                is WatchInstructionsDecisionOutcome.Decided -> {
                    resolutionBus.notifyChanged()
                    latest.copy(state = outcome.state, deciding = null, decided = decision)
                }
                is WatchInstructionsDecisionOutcome.Superseded -> {
                    resolutionBus.notifyChanged()
                    val state = outcome.latest ?: latest.state
                    latest.copy(
                        state = state,
                        stepUpRequired = state.change?.stepUpRequired ?: latest.stepUpRequired,
                        deciding = null,
                        message = if (state.change == null) {
                            WatchInstructionsNotice.AlreadyDecided
                        } else {
                            WatchInstructionsNotice.Superseded
                        },
                    )
                }
                is WatchInstructionsDecisionOutcome.Failed -> if (watchInstructionsDecidedOnlyInPortal(outcome.error)) {
                    latest.copy(state = outcome.latest ?: latest.state, deciding = null, decidable = false)
                } else {
                    latest.copy(
                        state = outcome.latest ?: latest.state,
                        deciding = null,
                        message = watchInstructionsFailure(outcome.error),
                    )
                }
            }
        }
    }
}

/** The decision itself. Render-only, so previews and screenshots show every state. */
@Composable
fun WatchInstructionChangeCard(
    ui: WatchInstructionChangeUi,
    /** Who asked, as the owner named the connection; null says "the agent". */
    agentName: String?,
    onDecide: (WatchInstructionsDecision) -> Unit,
    modifier: Modifier = Modifier,
    onRetry: () -> Unit = {},
) {
    if (ui.unread) {
        val retry = stringResource(R.string.gateway_settings_try_again)
        RowGroup(modifier.testTag("watch-instruction-change-unread")) {
            row {
                GroupedContent {
                    NoticeLine(Icons.Outlined.WarningAmber, stringResource(R.string.watch_instruction_change_unread), OmTheme.colors.warning)
                }
            }
            action(retry, onClick = onRetry)
        }
        return
    }
    val change = ui.state.change
    if (change == null) {
        SettledLine(ui, modifier)
        return
    }
    val c = OmTheme.colors
    val asker = watchInstructionsAgentLabel(agentName)
    RowGroup(modifier.testTag("watch-instruction-change")) {
        row {
            GroupedContent {
                Text(
                    stringResource(R.string.watch_instruction_change_title, asker),
                    style = MaterialTheme.typography.titleMedium,
                    color = c.textPrimary,
                    modifier = Modifier.semantics { heading() },
                )
                Text(watchInstructionsLede(change), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
            }
        }
        row {
            VersionBlock(
                stringResource(R.string.watch_instruction_change_now),
                ui.state.current,
                empty = stringResource(R.string.watch_instruction_change_none),
                proposed = false,
            )
        }
        row {
            VersionBlock(
                stringResource(R.string.watch_instruction_change_proposed),
                change.proposed,
                empty = stringResource(R.string.watch_instruction_change_removal),
                proposed = true,
            )
        }
        row {
            GroupedContent {
                ui.message?.let { NoticeLine(Icons.Outlined.WarningAmber, it.text(), c.warning) }
                if (ui.decidable) Answers(ui, onDecide) else PortalOnly(ui.portalUrl)
            }
        }
    }
}

@Composable
private fun PortalOnly(portalUrl: String?) {
    NoticeLine(Icons.Outlined.Info, stringResource(R.string.watch_instruction_change_portal_only), OmTheme.colors.textSecondary)
    val uriHandler = LocalUriHandler.current
    portalUrl?.let { url ->
        OutlinedButton(
            onClick = { runCatching { uriHandler.openUri(url) } },
            modifier = Modifier.fillMaxWidth().testTag("watch-instruction-change-portal"),
        ) {
            Text(stringResource(R.string.watch_instruction_change_open_portal))
        }
    }
}

@Composable
private fun Answers(ui: WatchInstructionChangeUi, onDecide: (WatchInstructionsDecision) -> Unit) {
    if (ui.stepUpRequired) {
        Text(
            stringResource(R.string.watch_instruction_change_passkey_hint),
            style = MaterialTheme.typography.bodySmall,
            color = OmTheme.colors.textSecondary,
        )
    }
    Button(
        onClick = { onDecide(WatchInstructionsDecision.APPROVE) },
        enabled = ui.deciding == null,
        modifier = Modifier.fillMaxWidth().testTag("watch-instruction-change-approve"),
    ) {
        if (ui.deciding == WatchInstructionsDecision.APPROVE) {
            OmSpinner(Modifier.size(16.dp), strokeWidth = 2.dp)
        } else {
            Text(stringResource(watchInstructionsApproveLabel(ui.stepUpRequired)))
        }
    }
    OutlinedButton(
        onClick = { onDecide(WatchInstructionsDecision.KEEP) },
        enabled = ui.deciding == null,
        modifier = Modifier.fillMaxWidth().testTag("watch-instruction-change-keep"),
    ) {
        if (ui.deciding == WatchInstructionsDecision.KEEP) {
            OmSpinner(Modifier.size(16.dp), strokeWidth = 2.dp)
        } else {
            Text(stringResource(R.string.watch_instruction_change_keep))
        }
    }
}

@Composable
private fun watchInstructionsLede(change: WatchInstructionsChange): String {
    val asked = change.requestedAt?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
        ?: return stringResource(R.string.watch_instruction_change_lede)
    return stringResource(R.string.watch_instruction_change_lede_asked, TimeFormat.relative(asked))
}

/** One version of a watch's instructions: the agent's own words, quoted exactly, and the start. */
@Composable
private fun VersionBlock(title: String, version: PrivacyWatchInstructions?, empty: String, proposed: Boolean) {
    val c = OmTheme.colors
    GroupedContent {
        Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = if (proposed) c.accent else c.textSecondary)
            Text(
                version?.instructions ?: empty,
                style = MaterialTheme.typography.bodyLarge,
                color = if (version?.instructions == null) c.textSecondary else c.textPrimary,
            )
            version?.prefer?.let { Text(it.text, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
        }
    }
}

/** After a decision, or a change that no longer waits: one line. */
@Composable
private fun SettledLine(ui: WatchInstructionChangeUi, modifier: Modifier) {
    val c = OmTheme.colors
    when {
        ui.decided != null -> NoticeLine(
            Icons.Outlined.CheckCircle,
            stringResource(
                if (ui.decided == WatchInstructionsDecision.APPROVE) {
                    R.string.watch_instruction_change_approved
                } else {
                    R.string.watch_instruction_change_kept
                },
            ),
            c.success,
            modifier,
        )
        ui.message != null -> NoticeLine(Icons.Outlined.Info, ui.message.text(), c.textSecondary, modifier)
    }
}

@Composable
private fun NoticeLine(icon: ImageVector, text: String, tint: Color, modifier: Modifier = Modifier) {
    Row(
        modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(16.dp).padding(top = 1.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = tint)
    }
}
