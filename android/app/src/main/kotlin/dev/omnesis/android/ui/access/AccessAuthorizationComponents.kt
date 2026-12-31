// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.transport.dto.AccessAuthorizationRequest
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.AccessWatchApproval
import dev.omnesis.android.ui.pairing.VerificationCode

/** The code of the request, for the owner to compare with the one the assistant's sign-in page shows. */
@Composable
internal fun CodeComparison(code: String) {
    Column(Modifier.fillMaxWidth().padding(bottom = AccessUi.SectionGap - OmSpacing.md)) {
        AccessSectionHeading(stringResource(R.string.access_auth_compare_code))
        AccessGap(AccessUi.HeadingGap)
        VerificationCode(
            code,
            Modifier.fillMaxWidth().background(AccessUi.colors.surface, RoundedCornerShape(12.dp)).padding(16.dp).testTag("access.code"),
            TextAlign.Center,
        )
    }
}

/**
 * The last look before access is granted: which connection gets it and which access level it uses.
 * A new level, or the client's own access on a gateway without connections, is followed by every
 * decision this approval made, as the level editor's review of a new level states them; an existing
 * level, chosen or kept by a replaced connection, shows its capability pills on its own row instead.
 * [legacyConnectionName] is the connection a gateway that predates connections reconnects the client
 * to. [change] returns to the step a row was decided on.
 */
@Composable
internal fun ReviewStep(
    request: AccessAuthorizationRequest,
    overview: AccessOverview,
    form: AccessAuthorizationForm,
    legacyConnectionName: String? = null,
    positions: List<AccessAuthorizationPosition> = emptyList(),
    change: (AccessAuthorizationPosition) -> Unit = {},
) {
    val review = remember(form, overview, request, legacyConnectionName) {
        reviewSummary(request, overview, form, legacyConnectionName)
    }
    val connection = positions.firstOrNull { it.step == AccessAuthorizationStep.CONNECTION }
    val permissions = positions.firstOrNull { it.step == AccessAuthorizationStep.PERMISSIONS }
    Column {
        AccessSectionHeading(stringResource(R.string.access_auth_review_title))
        AccessGap(AccessUi.HeadingGap)
        val levelTitle = stringResource(R.string.access_auth_review_row_level)
        val identity = listOfNotNull(stringResource(R.string.access_auth_review_row_connection) to review.connectionName,
            review.accessLevel?.let { levelTitle to if (review.newLevel) stringResource(R.string.access_auth_review_new_level, it) else it },
            review.replaces?.let { stringResource(R.string.access_auth_review_row_replaces) to stringResource(R.string.access_auth_review_replaces_value, it) })
        // This approval decides a new level's permissions, or the client's own on a gateway without connections;
        // those decisions follow as rows, Permissions with its pills. An existing level is taken as it is: its
        // row carries the pills it was listed with, so the thing being approved looks like the thing picked.
        val decides = form.decidesPermissions
        identity.forEach { (title, value) ->
            AccessDecisionRow(title, value, action = stringResource(R.string.access_action_change).takeIf { connection != null }, actionDescription = changeDescription(title),
                capabilities = AccessCapabilityHoldings.of(review.rules).takeIf { title == levelTitle && !decides }) { connection?.let(change) }
        }
        // An existing level is listed read-only under its row, decision by decision as the level page states them.
        if (!decides && (review.replaces == null || review.rules.any { it.scopePolicies.isNotEmpty() || it.watches != AccessWatchApproval.OFF })) {
            val decisions = levelDecisions("", review.rules, overview, directLinkedIn(review.rules)).filter { it.page != AccessLevelPage.NAME && it.page != AccessLevelPage.PERMISSIONS }
            decisions.forEachIndexed { index, decision -> AccessDecisionRow(decision, last = index == decisions.lastIndex) }
        }
        // The approval's walk never asks how approvals are offered in the agent's app: that row reports what the new
        // level starts with, and the level's page changes it later.
        if (decides) AccessDecisionSummary(review.rules, overview, linked = review.linked, showWatches = form.level.showsWatches,
            changeable = { it != AccessLevelPage.AGENT_APP }, change = if (permissions == null) null else { page ->
            val target = if (page == AccessLevelPage.PERMISSIONS) permissions
                else positions.firstOrNull { it.dataPage == page } ?: positions.firstOrNull { it.dataPage != null && it.dataPage.capability() == page.capability() }
            target?.let(change)
        })
        // The sign-in can inherit restrictions from a level or an existing connection, even with Lab off.
        review.rules.forEach { rule ->
            rule.scopePolicies.filter { sourceAllowed(rule.sources, it.sourceId) }.forEach { policy ->
                val source = overview.sources.firstOrNull { it.id == policy.sourceId } ?: disconnectedAccount(policy.sourceId)
                AccessGap(OmSpacing.lg)
                AccessSectionHeading("${rule.capability.title} · ${source.accountName().line}")
                AccessGap(AccessUi.HeadingGap)
                AccessPill(scopePolicySummary(policy), scopePolicyTone(policy))
            }
        }
        AccessGap(OmSpacing.lg)
        sharedLevelFootnote(review.otherConnections)?.let {
            AccessDetailText(it)
            AccessGap(OmSpacing.sm)
        }
        AccessDetailText(stringResource(R.string.access_auth_review_footnote))
    }
}

/**
 * The approval's actions: deny or go back at the leading edge, and the step's one primary action filling the rest.
 * [note] says above them what the step is still waiting for.
 */
@Composable
internal fun WizardActions(
    first: Boolean,
    last: Boolean,
    canContinue: Boolean,
    deciding: Boolean,
    note: String? = null,
    onBack: () -> Unit,
    onContinue: () -> Unit,
    onDeny: () -> Unit,
    onAllow: () -> Unit,
) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = AccessUi.Inset).padding(top = 12.dp, bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        note?.let { AccessDetailText(it) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OmSpacing.md), verticalAlignment = Alignment.CenterVertically) {
            AccessTextAction(stringResource(if (first) R.string.access_auth_action_deny else R.string.access_action_back), Modifier.padding(horizontal = OmSpacing.md), enabled = !deciding, danger = first, style = AccessType.Button, alignment = Alignment.Center, onClick = if (first) onDeny else onBack)
            AccessPrimaryButton(stringResource(if (last) R.string.access_auth_action_allow else R.string.access_action_continue), enabled = canContinue && !deciding, modifier = Modifier.weight(1f), onClick = if (last) onAllow else onContinue)
        }
    }
}
