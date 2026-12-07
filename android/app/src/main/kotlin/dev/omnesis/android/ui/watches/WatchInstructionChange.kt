// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.EditNote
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmRadius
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
    val message: String? = null,
    /** The decision the gateway just took, said once after it lands. */
    val decided: WatchInstructionsDecision? = null,
    /** The watch's page in the gateway's portal, offered where only the portal decides. */
    val portalUrl: String? = null,
) {
    /** Whether the card has anything to show. */
    val visible: Boolean get() = state.change != null || decided != null || message != null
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
internal fun watchInstructionsFailure(error: Throwable): String? = when {
    error is GatewayStepUpException || stepUpRefusal(error) != null -> watchApprovalErrorMessage(error)
    else -> "Your decision could not be saved. Refresh and try again."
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

/** What the card says when the change it showed no longer waits (the same words on iOS). */
internal const val WATCH_INSTRUCTIONS_ALREADY_DECIDED = "This change was already decided."
internal const val WATCH_INSTRUCTIONS_SUPERSEDED = "The agent asked for another change since. This is what waits now."

/** What a gateway that decides only in its portal says in place of the two answers. */
internal const val WATCH_INSTRUCTIONS_PORTAL_ONLY =
    "Your gateway takes this decision only in its web portal. Open the watch there to decide."

/** The approve button's words: a passkey the gateway will ask for is named before the tap. */
internal fun watchInstructionsApproveLabel(stepUpRequired: Boolean): String =
    if (stepUpRequired) "Approve with passkey" else "Approve change"

/** Who asked, for the card's title. */
internal fun watchInstructionsAgentName(disclosure: WatchDisclosureDto?): String =
    disclosure?.integrationName?.trim()?.takeIf { it.isNotEmpty() } ?: "The agent"

/**
 * Reads a watch's instructions and decides a change waiting on it. Absent instructions (a watch
 * no connected app keeps, or a gateway without them) leave the card empty and say nothing.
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
        if (_state.value?.deciding != null) return
        val current = ++generation
        viewModelScope.launch {
            val gateway = session.session ?: return@launch
            val loaded = try {
                gateway.watches.instructions(watchId)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                // Nothing to decide on a watch the gateway keeps no instructions for; any other
                // failure leaves the last answer standing.
                if (current == generation && error is GatewayException.NotFound) _state.value = null
                return@launch
            }
            if (current != generation) return@launch
            val portalUrl = runCatching { session.requireSession().pairing }.getOrNull()
                ?.let { watchPortalUrl(it.url, watchId) }
            _state.value = (_state.value ?: WatchInstructionChangeUi(loaded)).copy(
                state = loaded,
                stepUpRequired = loaded.change?.stepUpRequired ?: false,
                portalUrl = portalUrl,
            )
        }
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
                            WATCH_INSTRUCTIONS_ALREADY_DECIDED
                        } else {
                            WATCH_INSTRUCTIONS_SUPERSEDED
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
    agentName: String,
    onDecide: (WatchInstructionsDecision) -> Unit,
    modifier: Modifier = Modifier,
) {
    val change = ui.state.change
    if (change == null) {
        SettledLine(ui, modifier)
        return
    }
    val c = OmTheme.colors
    val shape = RoundedCornerShape(OmRadius.medium)
    Column(
        modifier
            .fillMaxWidth()
            .background(c.bgSecondary, shape)
            .border(1.dp, c.warning.copy(alpha = 0.45f), shape)
            .padding(OmSpacing.md)
            .testTag("watch-instruction-change"),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            Box(
                Modifier
                    .size(26.dp)
                    .background(c.warning.copy(alpha = 0.13f), RoundedCornerShape(OmRadius.small)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Outlined.EditNote, contentDescription = null, tint = c.warning, modifier = Modifier.size(16.dp))
            }
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
                Text(
                    "$agentName wants to change what happens when this watch fires",
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = c.textPrimary,
                    modifier = Modifier.semantics { heading() },
                )
                Text(
                    watchInstructionsLede(change),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
            }
        }
        VersionBlock("Now", ui.state.current, empty = "No instructions.", proposed = false)
        VersionBlock("Proposed", change.proposed, empty = "Remove the instructions.", proposed = true)
        ui.message?.let { StatusLine(Icons.Outlined.WarningAmber, it, c.warning) }
        if (!ui.decidable) {
            StatusLine(Icons.Outlined.Info, WATCH_INSTRUCTIONS_PORTAL_ONLY, c.textSecondary)
            ui.portalUrl?.let { url ->
                val uriHandler = LocalUriHandler.current
                OutlinedButton(
                    onClick = { runCatching { uriHandler.openUri(url) } },
                    modifier = Modifier.fillMaxWidth().testTag("watch-instruction-change-portal"),
                ) {
                    Text("Open in the portal")
                }
            }
            return@Column
        }
        if (ui.stepUpRequired) {
            Text(
                "Approving opens your gateway's own page, where your passkey confirms it.",
                style = MaterialTheme.typography.bodySmall,
                color = c.textSecondary,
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
                Text(watchInstructionsApproveLabel(ui.stepUpRequired))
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
                Text("Keep current")
            }
        }
    }
}

private fun watchInstructionsLede(change: WatchInstructionsChange): String {
    val suffix = "Until you approve, firings keep using the current instructions."
    val asked = change.requestedAt?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
        ?: return suffix
    return "Asked ${TimeFormat.relative(asked)}. $suffix"
}

/** One version of a watch's instructions: the agent's own words, quoted exactly, and the start. */
@Composable
private fun VersionBlock(title: String, version: PrivacyWatchInstructions?, empty: String, proposed: Boolean) {
    val c = OmTheme.colors
    val shape = RoundedCornerShape(OmRadius.small)
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            title.uppercase(),
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
            color = if (proposed) c.accent else c.textSecondary,
        )
        Column(
            Modifier
                .fillMaxWidth()
                .background(c.bgPrimary, shape)
                .border(1.dp, if (proposed) c.accent.copy(alpha = 0.6f) else c.border, shape)
                .padding(OmSpacing.md),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                version?.instructions ?: empty,
                style = MaterialTheme.typography.bodyMedium,
                color = if (version?.instructions == null) c.textSecondary else c.textPrimary,
            )
            version?.prefer?.let {
                Text(it.text, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            }
        }
    }
}

/** After a decision, or a change that no longer waits: one line. */
@Composable
private fun SettledLine(ui: WatchInstructionChangeUi, modifier: Modifier) {
    val c = OmTheme.colors
    when {
        ui.decided != null -> StatusLine(
            Icons.Outlined.CheckCircle,
            if (ui.decided == WatchInstructionsDecision.APPROVE) {
                "Approved. Firings now follow the new instructions."
            } else {
                "Kept the current instructions. The agent's change was dropped."
            },
            c.success,
            modifier,
        )
        ui.message != null -> StatusLine(Icons.Outlined.Info, ui.message, c.textSecondary, modifier)
    }
}

@Composable
private fun StatusLine(icon: ImageVector, text: String, tint: Color, modifier: Modifier = Modifier) {
    Row(
        modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(16.dp).padding(top = 1.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = tint)
    }
}
