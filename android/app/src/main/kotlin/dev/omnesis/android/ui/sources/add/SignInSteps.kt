// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.sourcesetup.SignInAddress
import dev.omnesis.android.transport.sourcesetup.SignInChallenge
import dev.omnesis.android.transport.sourcesetup.SignInStep
import dev.omnesis.android.transport.sourcesetup.WidgetOrigins
import dev.omnesis.android.transport.sourcesetup.matchesPattern
import dev.omnesis.android.ui.access.AccessPrimaryButton
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedSecondaryButton
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.NoteTone
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.devices.QrCodeView
import dev.omnesis.android.ui.devices.encodeQr
import java.io.File
import kotlinx.coroutines.launch

/** Whatever a running sign-in asks for, drawn from the kind of step and the source's own words. */
@Composable
internal fun SignInStepContent(
    signIn: SourceSignIn,
    providerName: String,
    /** The computer the source runs on. */
    machine: String?,
    widgetOrigins: WidgetOrigins,
    widgetHost: WidgetHost?,
) {
    val context = LocalContext.current
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { signIn.isInFront() }
    LaunchedEffect(signIn.opening) { signIn.opening?.let { signIn.show(it, context) } }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.lg)) {
        if (signIn.isReconnecting || signIn.isCodeWaiting) SetupNote(NoteTone.WARNING, text = stringResource(R.string.add_source_reconnecting))
        when (val step = signIn.step) {
            SignInStep.Starting -> SetupWorking(stringResource(R.string.add_source_starting))
            is SignInStep.Waiting -> SetupWorking(step.message ?: stringResource(R.string.add_source_waiting))
            is SignInStep.Finishing -> SetupWorking(step.message ?: stringResource(R.string.add_source_code_submitted))
            is SignInStep.Page -> if (signIn.hasReturned) {
                if (!signIn.isCodeWaiting) SetupWorking(stringResource(R.string.add_source_code_submitted))
            } else {
                key(step.url) { PageStep(signIn, step, providerName, machine) }
            }
            is SignInStep.Scan -> ScanStep(step, providerName)
            is SignInStep.Code -> key(step.id) { CodeStep(signIn, step.id, step.challenge) }
            is SignInStep.Fields -> key(step.id) { FieldsStep(signIn, step.id, step.challenge) }
            is SignInStep.Widget -> WidgetStep(signIn, step, widgetOrigins, widgetHost)
            is SignInStep.Unsupported -> {
                SetupHeading(step.title, step.instructions)
                SetupNote(NoteTone.WARNING, text = stringResource(R.string.add_source_unsupported_step))
            }
        }
        signIn.status?.let { SetupLead(it) }
        signIn.note?.let { SetupWorking(it.text()) }
        signIn.answerProblem?.let { SetupNote(NoteTone.DANGER, text = it.text()) }
    }
}

/** Opens a page the provider named, unless it is not a web page at all. */
internal fun UriHandler.openWebPage(address: String) {
    if (SignInAddress.isWebPage(address)) runCatching { openUri(address) }
}

/** A page to sign in on, in a browser. */
@Composable
private fun PageStep(signIn: SourceSignIn, page: SignInStep.Page, providerName: String, machine: String?) {
    val browser = LocalUriHandler.current
    SetupHeading(page.title ?: stringResource(R.string.add_source_complete_provider, providerName), page.instructions)
    if (page.finishesOnCollector && !signIn.comesBack) {
        LoopbackHandover(signIn, page, machine ?: stringResource(R.string.add_source_loopback_machine))
        return
    }
    AccessPrimaryButton(stringResource(R.string.add_source_open_sign_in), enabled = signIn.opening == null) {
        if (signIn.comesBack) signIn.openPage() else browser.openWebPage(page.url)
    }
    SetupLead(stringResource(if (signIn.comesBack) R.string.add_source_comes_back else R.string.add_source_return_here))
    if (page.acceptsPaste || signIn.otherWay != null) {
        var isOpen by rememberSaveable { mutableStateOf(false) }
        SetupFold(stringResource(R.string.add_source_not_back), isOpen, { isOpen = !isOpen }) {
            if (page.acceptsPaste) PasteForm(signIn)
            OtherWay(signIn)
        }
    }
}

/** Starts the sign-in over on the next address the provider can send it back to, when there is one. */
@Composable
private fun OtherWay(signIn: SourceSignIn) {
    if (signIn.otherWay == null) return
    SetupLead(stringResource(R.string.add_source_other_way_body))
    SetupQuietButton(stringResource(R.string.add_source_other_way), onClick = signIn::goAnotherWay)
}

/**
 * A sign-in whose last page only loads on the collector's own computer: the link goes there, and
 * this screen waits. Going on here stays possible.
 */
@Composable
private fun LoopbackHandover(signIn: SourceSignIn, page: SignInStep.Page, machine: String) {
    val browser = LocalUriHandler.current
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    var continuesHere by rememberSaveable { mutableStateOf(false) }
    var isCopied by rememberSaveable { mutableStateOf(false) }
    val shareLabel = stringResource(R.string.add_source_share_link)
    SetupNote(
        NoteTone.WARNING,
        title = stringResource(R.string.add_source_loopback_title, machine),
        text = stringResource(R.string.add_source_loopback_screen_waits, machine),
    )
    AccessPrimaryButton(stringResource(R.string.add_source_copy_link), enabled = true) {
        clipboard.setText(AnnotatedString(page.url))
        isCopied = true
    }
    GroupedSecondaryButton(shareLabel) {
        context.share(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, page.url), shareLabel)
    }
    if (isCopied) Text(stringResource(R.string.add_source_link_copied), style = SetupSmall, color = OmTheme.colors.success)
    SetupWorking(stringResource(R.string.add_source_loopback_waiting, machine))
    SetupFold(stringResource(R.string.add_source_continue_here), continuesHere, { continuesHere = !continuesHere }) {
        SetupLead(
            stringResource(
                if (page.acceptsPaste) R.string.add_source_continue_here_paste else R.string.add_source_continue_here_open,
                machine,
            ),
        )
        GroupedSecondaryButton(stringResource(R.string.add_source_open_here)) { browser.openWebPage(page.url) }
        if (page.acceptsPaste) PasteForm(signIn)
    }
    OtherWay(signIn)
}

/** Takes the address of the browser's last page, or the code in it. */
@Composable
private fun PasteForm(signIn: SourceSignIn) {
    val scope = rememberCoroutineScope()
    // The code is a credential while it lasts, so it is not written to saved state.
    var text by remember { mutableStateOf("") }
    val send = { scope.launch { signIn.submitCode(text) }; Unit }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        RowGroup {
            row {
                GroupedContent {
                    GroupedTextField(
                        label = stringResource(R.string.add_source_paste_label),
                        value = text,
                        onChange = { text = it },
                        placeholder = stringResource(R.string.add_source_paste_placeholder),
                        onSend = send,
                    )
                }
            }
        }
        GroupedSecondaryButton(
            stringResource(if (signIn.isSending) R.string.add_source_submitting else R.string.add_source_submit_code),
            enabled = !signIn.isSending && text.isNotBlank(),
            onClick = send,
        )
    }
}

/** A code another app has to scan. */
@Composable
private fun ScanStep(step: SignInStep.Scan, providerName: String) {
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    val title = step.title ?: stringResource(R.string.add_source_scan_with, providerName)
    val shareLabel = stringResource(R.string.add_source_share_code)
    SetupHeading(
        title,
        step.instructions ?: if (step.title == null) stringResource(R.string.add_source_linked_devices, providerName) else null,
    )
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { QrCodeView(step.data, side = 240, description = title) }
    SetupLead(stringResource(R.string.add_source_qr_same_phone))
    GroupedSecondaryButton(shareLabel) {
        encodeQr(step.data)?.let { context.shareImage(it.asAndroidBitmap(), shareLabel) }
    }
    SetupQuietButton(stringResource(R.string.add_source_copy_code)) { clipboard.setText(AnnotatedString(step.data)) }
}

/** A code the provider sent the person. */
@Composable
private fun CodeStep(signIn: SourceSignIn, id: String, challenge: SignInChallenge) {
    val scope = rememberCoroutineScope()
    var code by remember { mutableStateOf(challenge.prefill["code"].orEmpty()) }
    var problem by remember { mutableStateOf<Words?>(null) }
    val send = {
        val typed = code.trim()
        problem = when {
            typed.isEmpty() -> null
            !typed.matchesPattern(challenge.pattern) -> challenge.patternHint?.let(Words::Said) ?: words(R.string.add_source_param_invalid)
            else -> {
                scope.launch { signIn.answer(id, mapOf("code" to typed)) }
                null
            }
        }
    }
    SetupHeading(challenge.title, challenge.instructions)
    RowGroup {
        row {
            GroupedContent {
                val wrong = problem?.text()
                GroupedTextField(challenge.title, code, { code = it }, problem = wrong, showsLabel = false, onSend = send)
                wrong?.let { GroupedOutcome(it, failed = true) }
            }
        }
    }
    SendButton(signIn, isReady = code.isNotBlank(), onClick = send)
}

/** Values the provider wants typed in. */
@Composable
private fun FieldsStep(signIn: SourceSignIn, id: String, challenge: SignInChallenge) {
    val scope = rememberCoroutineScope()
    var values by remember { mutableStateOf(challenge.prefill) }
    var problems by remember { mutableStateOf<Map<String, Words>>(emptyMap()) }
    SetupHeading(challenge.title, challenge.instructions)
    RowGroup {
        challenge.fields.forEach { field ->
            row { SetupFormField(field, values[field.name].orEmpty(), problems[field.name]?.text()) { values = values + (field.name to it) } }
        }
    }
    SendButton(signIn, isReady = true) {
        problems = challenge.fields.problems(values)
        if (problems.isEmpty()) scope.launch { signIn.answer(id, values) }
    }
}

@Composable
private fun SendButton(signIn: SourceSignIn, isReady: Boolean, onClick: () -> Unit) {
    AccessPrimaryButton(
        stringResource(if (signIn.isSending) R.string.add_source_submitting else R.string.add_source_continue),
        enabled = isReady && !signIn.isSending,
        onClick = onClick,
    )
}

/** A sign-in that did not go through, and what can be done about it. */
@Composable
internal fun SignInFailedContent(problem: SignInProblem, canChangeCredentials: Boolean, host: SignInHost) {
    SetupNote(
        NoteTone.DANGER,
        title = problem.message.text(),
        details = listOfNotNull(problem.remedy, problem.wait?.let { stringResource(R.string.add_source_try_again_in, it.text()) }),
    )
    AccessPrimaryButton(stringResource(R.string.add_source_sign_in_again), enabled = true, onClick = host::retrySignIn)
    if (canChangeCredentials) GroupedSecondaryButton(stringResource(R.string.add_source_use_different_creds), onClick = host::changeCredentials)
}

/** A catalogue phrase at the start of a line. */
internal fun String.capitalizedFirst(): String = replaceFirstChar { it.titlecase() }

private fun Context.share(intent: Intent, label: String) {
    runCatching { startActivity(Intent.createChooser(intent, label)) }
}

internal fun Context.shareImage(image: Bitmap, label: String) {
    runCatching {
        val folder = File(cacheDir, "shared/sign-in").apply {
            deleteRecursively()
            mkdirs()
        }
        val file = folder.resolve("sign-in-code.png")
        file.outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        val uri = FileProvider.getUriForFile(this, "$packageName.shared", file)
        share(
            Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).apply { clipData = ClipData.newRawUri(label, uri) },
            label,
        )
    }
}
