// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.AccessAuthorizationRequest
import dev.omnesis.android.transport.dto.AccessOverview

/**
 * What the approved connection is called and which access level it uses — or, in replace
 * mode, which existing connection the new sign-in takes over. iOS and the portal ask the same
 * questions in the same words. The step is drawn with the level editor's headings, option cards
 * and name field. [levelNameTaken] marks the access level name the gateway refused as already
 * in use.
 */
@Composable
internal fun ConnectionStep(
    request: AccessAuthorizationRequest,
    overview: AccessOverview,
    form: AccessAuthorizationForm,
    nowMillis: Long,
    levelNameTaken: Boolean,
    update: (AccessAuthorizationForm) -> Unit,
) {
    val choice = form.connection ?: return
    val set: (AccessConnectionChoice) -> Unit = { update(form.copy(connection = it)) }
    if (choice.replacing) {
        ReplaceConnection(request, overview, choice, nowMillis, set)
    } else {
        ChooseAccessLevel(request, overview, form, choice, nowMillis, levelNameTaken, update, set)
    }
}

/** A heading of the step with the sentence that explains its choice. */
@Composable
private fun StepSection(title: String, explanation: String) {
    AccessSectionHeading(title)
    AccessGap(8.dp)
    Text(explanation, style = AccessType.Subtitle, color = AccessUi.colors.secondary)
    AccessGap(AccessUi.HeadingGap)
}

@Composable
private fun ChooseAccessLevel(
    request: AccessAuthorizationRequest,
    overview: AccessOverview,
    form: AccessAuthorizationForm,
    choice: AccessConnectionChoice,
    nowMillis: Long,
    levelNameTaken: Boolean,
    update: (AccessAuthorizationForm) -> Unit,
    set: (AccessConnectionChoice) -> Unit,
) {
    val suggested = choice.suggestedLevel(overview)
    // What marks the level the gateway suggests for this agent.
    val suggestedTag = stringResource(R.string.access_connect_suggested)
    Column {
        AccessSectionHeading(stringResource(R.string.access_connect_name_heading))
        AccessGap(AccessUi.HeadingGap)
        AccessNameField(choice.name, stringResource(R.string.access_connect_name_heading), choice.nameError) { set(choice.copy(name = it)) }
        AccessGap(AccessUi.SectionGap)
        StepSection(stringResource(R.string.access_connect_level_heading), stringResource(R.string.access_connect_level_explanation))
        AccessOptions {
            choice.orderedLevels(overview).forEach { level ->
                val isSuggested = level.id == suggested?.id
                // A level that cannot serve this request cannot be picked, and says why.
                val unavailable = unavailableReason(level.rules, request)
                AccessChoice(level.name, null, choice.levelId == level.id, enabled = unavailable == null, tag = suggestedTag.takeIf { isSuggested }, extra = {
                    AccessCapabilityPills(AccessCapabilityHoldings.of(level.rules), Modifier.alpha(if (unavailable == null) 1f else .55f))
                    AccessDetailText(connectionCountText(level.connectionCount), enabled = unavailable == null)
                    if (isSuggested) choice.proposal.match?.let { AccessDetailText(stringResource(R.string.access_connect_level_used_by, it.connectionName), enabled = unavailable == null) }
                    unavailable?.let { AccessDetailText(it) }
                }) { set(choice.copy(levelId = level.id)) }
            }
            AccessChoice(stringResource(R.string.access_level_new), null, choice.levelId == null) { set(choice.copy(levelId = null)) }
            // The new level is named as the level editor names one, under the option that creates it.
            if (choice.levelId == null) AccessNameField(form.level, overview, { update(form.copy(level = it)) }, taken = levelNameTaken)
        }
        if (liveConnections(overview, nowMillis).isNotEmpty()) {
            AccessGap(AccessUi.HeadingGap)
            AccessTextAction(stringResource(R.string.access_connect_switch_to_replace), wrapping = true) { set(choice.copy(replacing = true)) }
        }
    }
}

@Composable
private fun ReplaceConnection(
    request: AccessAuthorizationRequest,
    overview: AccessOverview,
    choice: AccessConnectionChoice,
    nowMillis: Long,
    set: (AccessConnectionChoice) -> Unit,
) {
    val suggestedId = choice.suggestedConnection(overview, nowMillis)?.id
    // What marks the connection the gateway suggests replacing.
    val suggestedTag = stringResource(R.string.access_connect_suggested)
    Column {
        StepSection(stringResource(R.string.access_connect_replace_heading), stringResource(R.string.access_connect_replace_explanation))
        AccessOptions {
            liveConnections(overview, nowMillis).forEach { target ->
                val isSuggested = target.id == suggestedId
                val unavailable = unavailableReason(target.grant.rules, request)
                AccessChoice(target.name, null, choice.connectionId == target.id, enabled = unavailable == null, tag = suggestedTag.takeIf { isSuggested }, extra = {
                    overview.levels.firstOrNull { it.id == target.grant.levelId }?.let { AccessDetailText(stringResource(R.string.access_connect_level_line, it.name), enabled = unavailable == null) }
                    AccessDetailText(lastUsedLabel(target.lastUsedAt, nowMillis), enabled = unavailable == null)
                    if (isSuggested) AccessDetailText(stringResource(R.string.access_connect_already_on_device), enabled = unavailable == null)
                    unavailable?.let { AccessDetailText(it) }
                }) { set(choice.copy(connectionId = target.id)) }
            }
        }
        AccessGap(AccessUi.HeadingGap)
        AccessTextAction(stringResource(R.string.access_connect_switch_to_new), wrapping = true) { set(choice.copy(replacing = false)) }
    }
}
