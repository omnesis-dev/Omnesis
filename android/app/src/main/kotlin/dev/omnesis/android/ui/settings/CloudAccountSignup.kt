// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.pairing.CLOUD_ACCOUNT_TURN_OFF_FOOTNOTE
import dev.omnesis.android.pairing.CloudAccountSignIn
import dev.omnesis.android.pairing.cloudAccountCreateRefused
import dev.omnesis.android.pairing.cloudAccountErrorText
import dev.omnesis.android.pairing.cloudAccountPasskeyPage
import dev.omnesis.android.pairing.cloudAccountSignIns
import dev.omnesis.android.transport.dto.CloudRelayStatus
import dev.omnesis.android.transport.dto.DeviceEnrollmentSettings
import dev.omnesis.android.ui.settings.gateway.phoneRouteWarning

/** Where creating an account needs an invite: why, and the field to paste it in. */
@Composable
internal fun InviteField(invite: String, problem: String?, enabled: Boolean, onChange: (String) -> Unit) {
    val label = stringResource(R.string.gateway_settings_invite_link)
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        Text(
            stringResource(R.string.cloud_account_signup_invite_only),
            style = MaterialTheme.typography.bodyMedium,
            color = OmTheme.colors.textPrimary,
            modifier = Modifier.testTag("cloudAccount.signupNote"),
        )
        OutlinedTextField(
            value = invite,
            onValueChange = onChange,
            enabled = enabled,
            isError = problem != null,
            maxLines = 3,
            placeholder = { Text(stringResource(R.string.gateway_settings_paste_the_invite_link_you_were_sent)) },
            supportingText = problem?.let { { Text(it) } },
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                keyboardType = KeyboardType.Uri,
            ),
            modifier = Modifier.fillMaxWidth().testTag("cloudAccount.invite").semantics { contentDescription = label },
        )
    }
}

/** Why the relay refused an invite, or null when [code] is about something else. */
@Composable
internal fun inviteRefusal(code: String?): String? = when {
    code == "signup-closed" || !cloudAccountCreateRefused(code) -> null
    code == "invite-used" -> stringResource(R.string.gateway_settings_that_invite_was_already_used_to_create)
    code == "invite-expired" -> stringResource(R.string.gateway_settings_that_invite_has_expired_ask_whoever)
    else -> stringResource(R.string.gateway_settings_that_invite_isnt_valid_check_that_you)
}

@Composable
internal fun unfinishedLede(status: CloudRelayStatus): String = stringResource(
    R.string.gateway_settings_this_gateway_has_reserved_an_address,
    cloudAccountErrorText(status.unfinished?.error)
        ?: stringResource(R.string.gateway_settings_it_stopped_before_the_sign_in_or_the),
)

/** Why this gateway is on no account any more, when that happened elsewhere. */
@Composable
internal fun accountNotice(status: CloudRelayStatus): String? = when (status.notice) {
    "account-deleted" -> stringResource(R.string.gateway_settings_your_omnesis_account_was_deleted_so)
    "gateway-removed" -> stringResource(R.string.gateway_settings_this_gateway_was_unlinked_from_your)
    else -> null
}

/** Shown once after someone who chose a new account signed in to one they had. */
@Composable
internal fun existingAccountNotice(status: CloudRelayStatus): String? {
    val connect = status.connect?.takeIf { it.state == "done" && it.existingAccount == true } ?: return null
    return if (connect.inviteUnused == true) {
        stringResource(R.string.gateway_settings_you_already_had_an_omnesis_account_so)
    } else {
        stringResource(R.string.gateway_settings_you_already_had_an_omnesis_account_so_2)
    }
}

/** The sign-ins on the account that this gateway has on record, and what each means for a new device. */
@Composable
internal fun SignInsSection(enrollment: DeviceEnrollmentSettings, date: (Long) -> String, onOpenPage: (String) -> Unit) {
    val signIns = cloudAccountSignIns(enrollment)
    if (signIns.isEmpty()) return
    val c = OmTheme.colors
    SectionLabel(stringResource(R.string.gateway_settings_sign_ins_on_your_account))
    OmnesisCard(Modifier.fillMaxWidth().testTag("cloudAccount.signIns"), padding = OmSpacing.lg) {
        Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            for (signIn in signIns) {
                Column {
                    Text(signInName(signIn), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = c.textPrimary)
                    Text(
                        listOfNotNull(
                            signInConfirmation(signIn.confirmedVia),
                            signIn.addedAtMillis?.let { stringResource(R.string.gateway_settings_added, date(it)) },
                        ).joinToString(" · "),
                        style = MaterialTheme.typography.bodySmall,
                        color = if (signIn.confirmedVia != null) c.textSecondary else c.warning,
                    )
                }
            }
            cloudAccountPasskeyPage(enrollment)?.let { page ->
                Text(
                    stringResource(R.string.gateway_settings_a_passkey_is_confirmed_once_on_this),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
                TextButton(onClick = { onOpenPage(page) }) { Text(stringResource(R.string.gateway_settings_open_the_gateways_page), color = c.accent) }
            }
        }
    }
}

/** The relay chooses a passkey's label, so it is quoted and can't pass for this screen's own words. */
@Composable
private fun signInName(signIn: CloudAccountSignIn): String {
    val label = signIn.label
    return when (signIn.type) {
        "apple" -> stringResource(R.string.gateway_settings_apple_account)
        "passkey" -> if (label == null) stringResource(R.string.gateway_settings_passkey) else stringResource(R.string.gateway_settings_passkey_2, label)
        else -> stringResource(R.string.gateway_settings_google_account)
    }
}

@Composable
private fun signInConfirmation(via: String?): String = when (via) {
    null -> stringResource(R.string.gateway_settings_not_confirmed_on_this_gateway_yet)
    "gateway-origin" -> stringResource(R.string.gateway_settings_confirmed_on_this_gateway)
    "android-app" -> stringResource(R.string.gateway_settings_confirmed_in_the_android_app)
    "native-apple-approval", "native-google-approval" -> stringResource(R.string.gateway_settings_confirmed_when_you_approved_a_device)
    "admin-app-google" -> stringResource(R.string.gateway_settings_confirmed_from_an_omnesis_app)
    else -> stringResource(R.string.gateway_settings_confirmed)
}

/** Asked while this phone reaches the gateway through the relay that is about to stop. */
@Composable
internal fun TurnOffRelayDialog(onDismiss: () -> Unit, onConfirm: () -> Unit) {
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = { Text(stringResource(R.string.gateway_settings_turn_off_the_omnesis_relay), color = c.textPrimary) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                Text(phoneRouteWarning(), color = c.textSecondary)
                Text(CLOUD_ACCOUNT_TURN_OFF_FOOTNOTE, color = c.textSecondary)
            }
        },
        confirmButton = { TextButton(onClick = onConfirm) { Text(stringResource(R.string.gateway_settings_turn_off), color = c.danger) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.settings_cancel), color = c.accent) } },
    )
}
