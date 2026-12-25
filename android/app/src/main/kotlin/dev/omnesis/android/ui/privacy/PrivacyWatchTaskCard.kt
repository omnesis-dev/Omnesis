// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.foundation.background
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
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalDetail
import dev.omnesis.android.transport.dto.PrivacyWatchTaskCopy
import dev.omnesis.android.transport.dto.PrivacyWatchTaskDestination
import dev.omnesis.android.transport.dto.WatchAskConnection
import dev.omnesis.android.transport.dto.WatchHookResponse
import dev.omnesis.android.transport.http.GatewayStepUpException
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.stepUpRefusal
import kotlinx.coroutines.CancellationException

/**
 * Whether approving this request approves the Claude task its agent supplied too: a request still
 * waiting that shows a task waiting for the owner.
 */
internal fun PrivacySubscriptionApprovalDetail.approvesTask(): Boolean =
    status == "pending" && deliverTo?.awaitingOwner == true

/**
 * Whether the owner answers this request's Claude task on its own: the request was approved
 * without it (through the approval hook, or before the task arrived), the task still waits, and
 * the gateway takes this app's answer ([capability], its `watchTaskConfirm`). A pending request
 * confirms its task with the approval instead, and a gateway without the capability only in its
 * portal, so neither shows the task's own buttons.
 */
internal fun PrivacySubscriptionApprovalDetail.taskAwaitsOwnAnswer(capability: Boolean): Boolean =
    capability && status == "approved" && deliverTo?.awaitingOwner == true

/** The owner's two answers to a Claude task waiting on an approved watch. */
enum class WatchTaskAnswer { CONFIRM, REMOVE }

/** How an answer to a waiting Claude task ended. */
internal sealed interface WatchTaskOutcome {
    /**
     * The gateway took it, or no task waits any more (a 404, a 409 `TASK_NOT_AWAITING`, or a
     * re-read showing it settled elsewhere). [latest] is the re-read, when it succeeded; [taken] says the gateway took this
     * answer itself.
     */
    data class Settled(val latest: PrivacySubscriptionApprovalDetail?, val taken: Boolean) : WatchTaskOutcome

    /** Nothing changed; [latest] is the re-read, when it succeeded. */
    data class Failed(val error: Throwable, val latest: PrivacySubscriptionApprovalDetail?) : WatchTaskOutcome
}

/**
 * Send an answer, then re-read the request either way: a success refreshes the card, and a lost
 * response does not prove the gateway refused, so a task that no longer waits is never offered
 * again as waiting.
 */
internal suspend fun answerWatchTaskAndReconcile(
    answer: suspend () -> Unit,
    reload: suspend () -> PrivacySubscriptionApprovalDetail,
): WatchTaskOutcome {
    val failure = try {
        answer()
        null
    } catch (cancellation: CancellationException) {
        throw cancellation
    } catch (error: Throwable) {
        error
    }
    val latest = try {
        reload()
    } catch (cancellation: CancellationException) {
        throw cancellation
    } catch (_: Throwable) {
        null
    }
    return when {
        failure == null -> WatchTaskOutcome.Settled(latest, taken = true)
        failure is GatewayException.NotFound -> WatchTaskOutcome.Settled(latest, taken = false)
        failure is GatewayException.ServerError && failure.code == TASK_NOT_AWAITING ->
            WatchTaskOutcome.Settled(latest, taken = false)
        latest != null && latest.deliverTo?.awaitingOwner != true -> WatchTaskOutcome.Settled(latest, taken = false)
        else -> WatchTaskOutcome.Failed(failure, latest)
    }
}

/** The 409 code for a removal whose named task no longer waits: it was confirmed or replaced. */
private const val TASK_NOT_AWAITING = "TASK_NOT_AWAITING"

/**
 * The request as it stands after the gateway took [answer] without a re-read to show it: a
 * confirmed task no longer waits, a removed one is gone.
 */
internal fun PrivacySubscriptionApprovalDetail.afterTaskAnswer(answer: WatchTaskAnswer): PrivacySubscriptionApprovalDetail =
    when (answer) {
        WatchTaskAnswer.CONFIRM -> copy(deliverTo = deliverTo?.copy(awaitingOwner = false))
        WatchTaskAnswer.REMOVE -> copy(deliverTo = null)
    }

/** What a failed answer says inline. */
sealed interface WatchTaskFailure {
    /** The passkey step-up did not confirm it; the words are the watch approval's. */
    data class StepUp(val message: String) : WatchTaskFailure

    /** The gateway takes this answer only in its portal: a plain 403, not a passkey refusal. */
    data object PortalOnly : WatchTaskFailure

    data object Generic : WatchTaskFailure
}

/** Null when there is nothing to say: closing the passkey page is the owner changing their mind. */
internal fun watchTaskFailure(error: Throwable): WatchTaskFailure? = when {
    error is GatewayStepUpException || stepUpRefusal(error) != null ->
        watchApprovalErrorMessage(error)?.let(WatchTaskFailure::StepUp)
    error is GatewayException.Forbidden -> WatchTaskFailure.PortalOnly
    else -> WatchTaskFailure.Generic
}

/** The task's own buttons and their state, shown only where [taskAwaitsOwnAnswer] holds. */
data class WatchTaskActionsUi(
    /** The answer on its way to the gateway. */
    val answering: WatchTaskAnswer? = null,
    /** Why the last answer did not go through. */
    val failure: WatchTaskFailure? = null,
    /** The watch's page in the gateway's portal, offered where only the portal confirms. */
    val portalUrl: String? = null,
)

/** Null keeps the gateway's default and the original confirmation body. */
data class WatchTaskChoice(
    val connections: List<WatchAskConnection> = emptyList(),
    val selectedId: String? = null,
) {
    fun select(id: String?) = copy(selectedId = id?.takeIf { key -> connections.any { it.grantId == key } })
}

internal fun WatchHookResponse.choiceFor(task: PrivacyWatchTaskDestination): WatchTaskChoice {
    val waiting = pendingTask(task.watchId)
    if (waiting == null || task.hookId != waiting.hookId || task.triggerId != waiting.triggerId) return WatchTaskChoice()
    return WatchTaskChoice(askConnections.filter {
        it.grantId.isNotBlank() && it.name.isNotBlank() && it.grantId != task.askGrantId
    }.distinctBy { it.grantId })
}

@Composable
private fun AskConnectionMenu(
    task: PrivacyWatchTaskDestination,
    choice: WatchTaskChoice,
    enabled: Boolean,
    onChoose: (String?) -> Unit,
) {
    var expanded by rememberSaveable(task.hookId) { mutableStateOf(false) }
    val defaultName = task.askConnectionName ?: stringResource(R.string.watch_task_default)
    val selected = choice.connections.firstOrNull { it.grantId == choice.selectedId }
    Text(stringResource(R.string.watch_task_ask), style = MaterialTheme.typography.labelMedium, color = OmTheme.colors.textSecondary)
    Box {
        OutlinedButton(
            onClick = { expanded = true },
            enabled = enabled,
            modifier = Modifier.fillMaxWidth().testTag("watch-task-connection"),
        ) {
            Text(selected?.name ?: defaultName, modifier = Modifier.weight(1f))
            Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null)
        }
        DropdownMenu(expanded = expanded && enabled, onDismissRequest = { expanded = false }) {
            DropdownMenuItem(text = { Text(defaultName) }, onClick = { expanded = false; onChoose(null) })
            choice.connections.forEach { connection ->
                DropdownMenuItem(
                    text = { Text(connection.name) },
                    onClick = { expanded = false; onChoose(connection.grantId) },
                )
            }
        }
    }
}

/**
 * The Claude scheduled task an agent supplied as its watch's destination, on the watch request:
 * its trigger id and the connection allowed to ask about each firing. The task's token never
 * reaches the app. With [actions], the owner confirms or removes a task still waiting on an
 * approved watch.
 */
@Composable
internal fun PrivacyWatchTaskCard(
    task: PrivacyWatchTaskDestination,
    actions: WatchTaskActionsUi? = null,
    onAnswer: (WatchTaskAnswer) -> Unit = {},
    choice: WatchTaskChoice = WatchTaskChoice(),
    onChoose: (String?) -> Unit = {},
    enabled: Boolean = true,
    /** Drawn as one group of a grouped page, with its answers inside. */
    inGroup: Boolean = false,
) {
    val c = OmTheme.colors
    val copy = PrivacyWatchTaskCopy.of(task)
    if (inGroup) {
        RowGroup(header = "Delivers to a Claude scheduled task") {
            row { GroupedContent { WatchTaskFacts(task, copy, actions, choice, enabled, onChoose) } }
            actions?.let { row { GroupedContent { WatchTaskActions(it, onAnswer) } } }
        }
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Text(
            "Delivers to a Claude scheduled task",
            style = MaterialTheme.typography.titleSmall,
            color = c.textPrimary,
        )
        Column(
            Modifier
                .fillMaxWidth()
                .background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
                .padding(OmSpacing.md),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            WatchTaskFacts(task, copy, actions, choice, enabled, onChoose)
        }
        actions?.let { WatchTaskActions(it, onAnswer) }
    }
}

@Composable
private fun WatchTaskFacts(
    task: PrivacyWatchTaskDestination,
    copy: PrivacyWatchTaskCopy,
    actions: WatchTaskActionsUi?,
    choice: WatchTaskChoice,
    enabled: Boolean,
    onChoose: (String?) -> Unit,
) {
    val c = OmTheme.colors
    Text(
        task.triggerId,
        style = MaterialTheme.typography.bodyMedium,
        fontFamily = FontFamily.Monospace,
        color = c.textPrimary,
        modifier = Modifier.testTag("privacy-watch-task-trigger"),
    )
    Text(copy.explanation, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
    if (task.awaitingOwner && choice.connections.isNotEmpty()) {
        AskConnectionMenu(task, choice, enabled && actions?.answering == null, onChoose)
    } else {
        Text(copy.asker, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
    }
    Text(
        if (actions != null) stringResource(R.string.privacy_watch_task_waiting) else copy.state,
        style = MaterialTheme.typography.bodySmall,
        color = if (task.awaitingOwner) c.warning else c.textSecondary,
    )
}

@Composable
private fun WatchTaskActions(ui: WatchTaskActionsUi, onAnswer: (WatchTaskAnswer) -> Unit) {
    val c = OmTheme.colors
    var confirmingRemoval by rememberSaveable { mutableStateOf(false) }
    when (val failure = ui.failure) {
        is WatchTaskFailure.StepUp -> TaskStatusLine(Icons.Outlined.Info, failure.message, c.warning)
        WatchTaskFailure.Generic ->
            TaskStatusLine(Icons.Outlined.Info, stringResource(R.string.privacy_watch_task_failed), c.warning)
        WatchTaskFailure.PortalOnly -> {
            TaskStatusLine(Icons.Outlined.Info, stringResource(R.string.privacy_watch_task_portal_only), c.textSecondary)
            ui.portalUrl?.let { url ->
                val uriHandler = LocalUriHandler.current
                OutlinedButton(
                    onClick = { runCatching { uriHandler.openUri(url) } },
                    modifier = Modifier.fillMaxWidth().testTag("privacy-watch-task-portal"),
                ) {
                    Text(stringResource(R.string.privacy_watch_task_open_portal))
                }
            }
            return
        }
        null -> Unit
    }
    Button(
        onClick = { onAnswer(WatchTaskAnswer.CONFIRM) },
        enabled = ui.answering == null,
        modifier = Modifier.fillMaxWidth().testTag("privacy-watch-task-confirm"),
    ) {
        if (ui.answering == WatchTaskAnswer.CONFIRM) {
            OmSpinner(Modifier.size(16.dp), strokeWidth = 2.dp)
        } else {
            Text(stringResource(R.string.privacy_watch_task_confirm))
        }
    }
    OutlinedButton(
        onClick = { confirmingRemoval = true },
        enabled = ui.answering == null,
        modifier = Modifier.fillMaxWidth().testTag("privacy-watch-task-remove"),
    ) {
        if (ui.answering == WatchTaskAnswer.REMOVE) {
            OmSpinner(Modifier.size(16.dp), strokeWidth = 2.dp)
        } else {
            Text(stringResource(R.string.privacy_watch_task_remove))
        }
    }
    if (confirmingRemoval) {
        AlertDialog(
            onDismissRequest = { confirmingRemoval = false },
            title = { Text(stringResource(R.string.privacy_watch_task_remove_title)) },
            text = { Text(stringResource(R.string.privacy_watch_task_remove_message)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmingRemoval = false
                        onAnswer(WatchTaskAnswer.REMOVE)
                    },
                    modifier = Modifier.testTag("privacy-watch-task-remove-confirm"),
                ) {
                    Text(stringResource(R.string.privacy_watch_task_remove), color = c.danger)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmingRemoval = false }) {
                    Text(stringResource(R.string.privacy_watch_task_cancel))
                }
            },
        )
    }
}

/** The line left where the task was, once the owner removed it here. */
@Composable
internal fun PrivacyWatchTaskRemovedLine() {
    TaskStatusLine(
        Icons.Outlined.CheckCircle,
        stringResource(R.string.privacy_watch_task_removed),
        OmTheme.colors.success,
    )
}

@Composable
private fun TaskStatusLine(icon: ImageVector, text: String, tint: Color) {
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(16.dp).padding(top = 1.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = tint)
    }
}
