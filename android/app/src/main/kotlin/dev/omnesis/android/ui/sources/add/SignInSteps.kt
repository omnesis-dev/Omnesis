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
import dev.omnesis.android.transport.sourcesetup.SignInAddress
import dev.omnesis.android.transport.sourcesetup.SignInChallenge
import dev.omnesis.android.transport.sourcesetup.SignInStep
import dev.omnesis.android.transport.sourcesetup.SourceOffer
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
    /** Null while what the computers offer is not known. */
    offer: SourceOffer?,
    /** The title while the provider asks for nothing. */
    name: String,
    providerName: String,
    /** The computer the source runs on. */
    machine: String?,
    widgetHost: WidgetHost?,
    /** What else the person has to know about this sign-in. */
    underTitle: (@Composable () -> Unit)? = null,
) {
    val context = LocalContext.current
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { signIn.isInFront() }
    LaunchedEffect(signIn.opening) { signIn.opening?.let { signIn.show(it, context) } }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.lg)) {
        val (asked, instructions) = signIn.stepWords(providerName)
        val title = asked?.ifEmpty { null } ?: name
        SourceHeading(offer, title, instructions)
        underTitle?.invoke()
        if (signIn.isReconnecting || signIn.isCodeWaiting) SetupNote(NoteTone.WARNING, text = stringResource(R.string.add_source_reconnecting))
        when (val step = signIn.step) {
            SignInStep.Starting -> SetupWorking(stringResource(R.string.add_source_starting))
            is SignInStep.Waiting -> SetupWorking(step.message ?: stringResource(R.string.add_source_waiting))
            is SignInStep.Finishing -> SetupWorking(step.message ?: stringResource(R.string.add_source_code_submitted))
            is SignInStep.Page -> if (signIn.hasReturned) {
                if (!signIn.isCodeWaiting) SetupWorking(stringResource(R.string.add_source_code_submitted))
            } else {
                key(step.url) { PageStep(signIn, step, machine) }
            }
            is SignInStep.Scan -> ScanStep(step, title)
            is SignInStep.Code -> key(step.id) { CodeStep(signIn, step.id, step.challenge) }
            is SignInStep.Fields -> key(step.id) { FieldsStep(signIn, step.id, step.challenge) }
            is SignInStep.Widget -> WidgetStep(signIn, step, offer?.widgetOrigins ?: WidgetOrigins(), widgetHost)
            is SignInStep.Unsupported -> SetupNote(NoteTone.WARNING, text = stringResource(R.string.add_source_unsupported_step))
        }
        signIn.status?.let { SetupLead(it) }
        signIn.note?.let { SetupWorking(it.text()) }
        signIn.answerProblem?.let { SetupNote(NoteTone.DANGER, text = it.text()) }
    }
}

/** What the step asks for and how to do it, in the source's own words; nothing while there is nothing to do. */
@Composable
private fun SourceSignIn.stepWords(providerName: String): Pair<String?, String?> =
    when (val step = step) {
        is SignInStep.Page ->
            if (hasReturned) null to null
            else (step.title ?: stringResource(R.string.add_source_complete_provider, providerName)) to step.instructions
        is SignInStep.Scan ->
            if (step.title != null) step.title to step.instructions
            else stringResource(R.string.add_source_scan_with, providerName) to
                (step.instructions ?: stringResource(R.string.add_source_linked_devices, providerName))
        is SignInStep.Code -> step.challenge.title to step.challenge.instructions
        is SignInStep.Fields -> step.challenge.title to step.challenge.instructions
        is SignInStep.Widget -> step.title to step.instructions
        is SignInStep.Unsupported -> step.title to step.instructions
        SignInStep.Starting, is SignInStep.Waiting, is SignInStep.Finishing -> null to null
    }

/** Opens a page the provider named, unless it is not a web page at all. */
internal fun UriHandler.openWebPage(address: String) {
    if (SignInAddress.isWebPage(address)) runCatching { openUri(address) }
}

/** A page to sign in on, in a browser. */
@Composable
private fun PageStep(signIn: SourceSignIn, page: SignInStep.Page, machine: String?) {
    val browser = LocalUriHandler.current
    val collector = machine ?: stringResource(R.string.add_source_loopback_machine).capitalizedFirst()
    var isPasting by rememberSaveable { mutableStateOf(false) }
    val ways = @Composable { SignInWays(signIn, page, collector, isPasting) { isPasting = it } }
    if (page.finishesOnCollector && !signIn.comesBack) return ways()
    // Pasting has a button of its own for the page.
    if (!isPasting) {
        AccessPrimaryButton(stringResource(R.string.add_source_open_sign_in), enabled = signIn.opening == null) {
            if (signIn.comesBack) signIn.openPage() else browser.openWebPage(page.url)
        }
        when {
            signIn.isAwaitingReturn -> SetupWorking(stringResource(R.string.add_source_awaiting_return))
            signIn.comesBack -> SetupLead(stringResource(R.string.add_source_comes_back))
            else -> SetupLead(stringResource(R.string.add_source_return_here))
        }
    }
    if (page.acceptsPaste || signIn.otherWay != null || page.ways.isNotEmpty()) {
        var isOpen by rememberSaveable { mutableStateOf(false) }
        val toggle = {
            isOpen = !isOpen
            isPasting = false
        }
        SetupFold(stringResource(R.string.add_source_not_back), isOpen, toggle) { ways() }
    }
}

/** A code another app has to scan. */
@Composable
private fun ScanStep(step: SignInStep.Scan, title: String) {
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    val shareLabel = stringResource(R.string.add_source_share_code)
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
    if (problem.isDeclined) {
        val nothing = stringResource(R.string.add_source_cancelled_body)
        val said = problem.remedy?.takeIf { it != nothing }
        SetupNote(NoteTone.NEUTRAL, if (said == null) problem.message.text() else nothing, said ?: nothing)
        AccessPrimaryButton(stringResource(R.string.add_source_try_again), enabled = true, onClick = host::retrySignIn)
        return
    }
    SetupNote(
        NoteTone.DANGER,
        title = problem.message.text(),
        details = listOfNotNull(problem.remedy, problem.wait?.let { stringResource(R.string.add_source_try_again_in, it.text()) }),
    )
    if (canChangeCredentials) {
        AccessPrimaryButton(stringResource(R.string.add_source_enter_again), enabled = true, onClick = host::changeCredentials)
        SetupQuietButton(stringResource(R.string.add_source_sign_in_again), onClick = host::retrySignIn)
    } else {
        AccessPrimaryButton(stringResource(R.string.add_source_sign_in_again), enabled = true, onClick = host::retrySignIn)
    }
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
