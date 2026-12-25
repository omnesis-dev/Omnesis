// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import android.annotation.SuppressLint
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.viewinterop.AndroidView
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.sourcesetup.SignInStep
import dev.omnesis.android.transport.sourcesetup.SourceWidgetSession
import dev.omnesis.android.transport.sourcesetup.WidgetOrigins
import dev.omnesis.android.ui.access.AccessFullscreenDialog
import dev.omnesis.android.ui.access.AccessPrimaryButton
import dev.omnesis.android.ui.common.NoteTone
import kotlinx.coroutines.launch
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream

/** The paired gateway, reached with the trust the pairing established. */
class WidgetHost(val client: OkHttpClient, val gateway: HttpUrl)

/** A sign-in the provider runs in a window of its own. */
@Composable
internal fun WidgetStep(signIn: SourceSignIn, widget: SignInStep.Widget, origins: WidgetOrigins, host: WidgetHost?) {
    val scope = rememberCoroutineScope()
    val isInspected = LocalInspectionMode.current
    var session by remember { mutableStateOf<SourceWidgetSession?>(null) }
    var failure by remember { mutableStateOf<Int?>(null) }
    var delivered by remember { mutableIntStateOf(0) }
    val open = {
        session = host?.let { SourceWidgetSession.open(it.gateway, widget, origins) }
        failure = if (session == null) R.string.add_source_widget_failed else null
    }
    LaunchedEffect(widget) { if (!isInspected) open() }

    SetupHeading(widget.title, widget.instructions)
    when (delivered) {
        0 -> SetupLead(stringResource(R.string.add_source_widget_complete))
        1 -> SetupNote(NoteTone.SUCCESS, text = stringResource(R.string.add_source_widget_one))
        else -> SetupNote(NoteTone.SUCCESS, text = stringResource(R.string.add_source_widget_many, delivered.toString()))
    }
    failure?.let { SetupNote(NoteTone.DANGER, text = stringResource(it)) }
    AccessPrimaryButton(stringResource(R.string.add_source_open_sign_in), enabled = true, onClick = open)

    val shown = session
    if (shown != null && host != null) {
        val close = { session = null }
        AccessFullscreenDialog(onDismissRequest = close) {
            WidgetWindow(shown, host, onClose = close) { event ->
                when (event) {
                    WidgetEvent.PageMissing -> {
                        failure = R.string.add_source_gateway_update
                        close()
                    }
                    is WidgetEvent.Reported -> when (val report = event.report) {
                        is SourceWidgetSession.Report.Result -> {
                            delivered += 1
                            scope.launch { signIn.submitWidgetResult(report.token, report.metadata) }
                        }
                        SourceWidgetSession.Report.Left -> close()
                        SourceWidgetSession.Report.Failed -> {
                            failure = R.string.add_source_widget_failed
                            close()
                        }
                    }
                }
            }
        }
    }
}

private sealed interface WidgetEvent {
    data class Reported(val report: SourceWidgetSession.Report) : WidgetEvent

    /** The gateway predates the page that hosts the provider's window. */
    data object PageMissing : WidgetEvent
}

/** The window itself, over the whole screen, with a way out of it. */
@Composable
private fun WidgetWindow(session: SourceWidgetSession, host: WidgetHost, onClose: () -> Unit, onEvent: (WidgetEvent) -> Unit) {
    Column(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary).systemBarsPadding().imePadding()) {
        TextButton(onClick = onClose) { Text(stringResource(R.string.add_source_close), color = OmTheme.colors.accent) }
        AndroidView(
            modifier = Modifier.fillMaxWidth().weight(1f),
            factory = { context -> widgetView(WebView(context), WidgetBrowser(session, host, onEvent)) },
            onRelease = { view ->
                (view.tag as WidgetBrowser).isClosed = true
                view.stopLoading()
                view.removeJavascriptInterface(BRIDGE)
                view.destroy()
            },
        )
    }
}

@SuppressLint("SetJavaScriptEnabled")
private fun widgetView(view: WebView, browser: WidgetBrowser): WebView = view.apply {
    tag = browser
    layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    setBackgroundColor(Color.TRANSPARENT)
    settings.javaScriptEnabled = true
    settings.domStorageEnabled = true
    settings.allowFileAccess = false
    settings.allowContentAccess = false
    settings.setSupportMultipleWindows(true)
    // The app shows no other web content, so nothing depends on cookies.
    CookieManager.getInstance().setAcceptCookie(false)
    CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
    webViewClient = browser
    webChromeClient = browser.windows
    addJavascriptInterface(browser, BRIDGE)
    loadUrl(browser.session.page.toString())
}

private const val BRIDGE = "omnesisWidgetBridge"

/** The way out of the page, in the shape the page looks for. */
private const val BRIDGE_SCRIPT =
    "window.webkit={messageHandlers:{omnesisWidget:{postMessage:(m)=>window.$BRIDGE.postMessage(JSON.stringify(m))}}};\n"

/**
 * Loads the gateway's page through the paired connection, keeps the window on that page, and
 * passes on what it reports.
 */
private class WidgetBrowser(
    val session: SourceWidgetSession,
    private val host: WidgetHost,
    private val onEvent: (WidgetEvent) -> Unit,
) : WebViewClient() {
    var isClosed = false
    private var hasStarted = false
    private val main = Handler(Looper.getMainLooper())

    val windows = object : WebChromeClient() {
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            fail()
            return false
        }
    }

    private fun tell(event: WidgetEvent) {
        main.post { if (!isClosed) onEvent(event) }
    }

    private fun fail() = tell(WidgetEvent.Reported(SourceWidgetSession.Report.Failed))

    /** Reachable from every frame; only the page itself was given the nonce a report has to carry. */
    @JavascriptInterface
    fun postMessage(message: String) {
        session.report(message)?.let { tell(WidgetEvent.Reported(it)) }
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        val url = request.url.toString()
        if (!session.isGateway(url)) return null
        if (request.method != "GET") return refusal()
        return try {
            val reply = host.client.newCall(Request.Builder().url(url).build()).execute()
            if (request.isForMainFrame && reply.code != 200) {
                reply.close()
                if (reply.code == 404) tell(WidgetEvent.PageMissing) else fail()
                return refusal()
            }
            val body = reply.body ?: return refusal()
            val stream: InputStream = if (reply.request.url.encodedPath.endsWith(HOST_SCRIPT)) {
                (BRIDGE_SCRIPT + body.string()).byteInputStream()
            } else {
                body.byteStream()
            }
            val type = body.contentType()
            WebResourceResponse(
                type?.let { "${it.type}/${it.subtype}" } ?: "application/octet-stream",
                type?.charset()?.name() ?: "utf-8",
                reply.code,
                reply.message.ifEmpty { "Reply" },
                reply.headers.toMap().filterKeys { it.lowercase() !in REWRITTEN_HEADERS },
                stream,
            )
        } catch (_: IOException) {
            if (request.isForMainFrame) fail()
            refusal()
        }
    }

    private fun refusal() = WebResourceResponse("text/plain", "utf-8", 403, "Refused", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    /** The window stays on the gateway's page; a frame in it stays with the provider. */
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url.toString()
        return if (request.isForMainFrame) url != session.page.toString() else !session.allowsFrame(url)
    }

    override fun onPageFinished(view: WebView, url: String) {
        if (isClosed || hasStarted || url != session.page.toString()) return
        hasStarted = true
        view.evaluateJavascript("typeof window.omnesisWidgetHost") { kind ->
            if (isClosed) return@evaluateJavascript
            // An older gateway answers this address with the portal itself.
            if (kind == "\"object\"") view.evaluateJavascript(session.script, null) else tell(WidgetEvent.PageMissing)
        }
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) fail()
    }

    private companion object {
        const val HOST_SCRIPT = "/native-widget-host.js"

        /** They describe the body as it travelled, not as it is handed over. */
        val REWRITTEN_HEADERS = setOf("content-length", "content-encoding", "transfer-encoding", "content-type")
    }
}
