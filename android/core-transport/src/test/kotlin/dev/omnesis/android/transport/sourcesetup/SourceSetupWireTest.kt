// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Reading the catalogue, a sign-in and its addresses off the wire, and opening a provider's own window. */
class SourceSetupWireTest {
    private val server = MockWebServer()

    @After
    fun stop() = server.shutdown()

    private fun json(text: String): JsonObject = OmnesisJson.parseToJsonElement(text).jsonObject

    private fun fixture(name: String) =
        json(checkNotNull(javaClass.classLoader?.getResource("wire-fixtures/$name.json")) { "missing fixture $name" }.readText())

    /** A gateway's record of a sign-in waiting on a fixture's challenge. */
    private fun stepFor(name: String): SignInStep {
        val pending = JsonObject(fixture(name).filterKeys { it in setOf("id", "challenge", "expectsAnswer") })
        return step(JsonObject(mapOf("state" to JsonPrimitive("awaiting"), "pendingChallenge" to pending)).toString())
    }

    private fun step(record: String, acceptsAuthCode: Boolean = false) =
        SignInStep.of(checkNotNull(SignInRecord.from(json(record))), acceptsAuthCode)

    @Test
    fun `reads every kind of step`() {
        assertEquals(SignInStep.Page("https://example.com/connect", "Connect account"), stepFor("auth-challenge-redirect"))
        val throughPage = stepFor("auth-challenge-redirect-page") as SignInStep.Page
        assertEquals("https://signin.example.com/return", throughPage.signInPage)
        assertFalse(throughPage.finishesOnCollector)
        assertEquals(SignInStep.Scan("fictional-pairing-payload", "Scan code"), stepFor("auth-challenge-qr"))
        val code = stepFor("auth-challenge-code") as SignInStep.Code
        assertEquals("question-code", code.id)
        assertEquals("Six digits", code.challenge.patternHint)
        val fields = (stepFor("auth-challenge-fields") as SignInStep.Fields).challenge.fields
        assertEquals(listOf("token" to "secret"), fields.map { it.name to it.type })
        assertTrue(stepFor("auth-challenge-widget") is SignInStep.Widget)
        assertNotNull((stepFor("auth-challenge-wait") as SignInStep.Waiting).message)
    }

    @Test
    fun `an unknown kind of step is named rather than hidden`() {
        val unknown = """{"state":"awaiting","pendingChallenge":{"id":"q","challenge":{"kind":"hologram","title":"Look here","instructions":"Hold still"}}}"""
        assertEquals(SignInStep.Unsupported("Look here", "Hold still"), step(unknown, acceptsAuthCode = true))
    }

    @Test
    fun `a loopback page finishes on the collector`() {
        val record = """{"state":"awaiting","pendingChallenge":{"id":"q","expectsAnswer":true,
            "challenge":{"kind":"redirect","title":"Sign in","url":"https://example.com/a","via":"loopback"}}}"""
        val page = step(record) as SignInStep.Page
        assertTrue(page.finishesOnCollector)
        assertTrue(page.acceptsPaste)
        for (via in listOf("gateway", "elsewhere", "something-new")) {
            assertFalse((step(record.replace("loopback", via)) as SignInStep.Page).finishesOnCollector)
        }
    }

    @Test
    fun `an older collector's address tells where it ends`() {
        val old = step("""{"state":"awaiting","authUrl":"https://accounts.example.com/o?redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fcb&x=1"}""", true)
        assertTrue((old as SignInStep.Page).finishesOnCollector)
        assertTrue(old.acceptsPaste)
        val elsewhere = step("""{"state":"awaiting","authUrl":"https://a.example.com/o?redirect_uri=https%3A%2F%2Fg.example.org%2Fcb"}""")
        assertFalse((elsewhere as SignInStep.Page).finishesOnCollector)
        assertFalse(elsewhere.acceptsPaste)
        assertTrue(SignInAddress.returnsToLoopback("https://a.example.com/o?redirect_uri=http%3A%2F%2F%5B%3A%3A1%5D%3A3000%2Fcb"))
    }

    @Test
    fun `a record keeps its state through completion`() {
        val sent = """{"state":"completing","authUrl":"https://example.com/a","message":"Reading your account"}"""
        assertEquals(SignInStep.Finishing("Reading your account"), step(sent, acceptsAuthCode = true))
        val done = checkNotNull(
            SignInRecord.from(
                json(
                    """{"state":"completed","resolvedAccountId":"workspace:demo",
                    "resolvedAccountIds":["workspace:demo","workspace:two","workspace:demo"],
                    "resolvedAccountStates":{"workspace:demo":{"status":"connected","expiresAt":"2030-01-01T00:00:00.000Z"}},
                    "resolvedNotices":[{"title":"History is partial","detail":"Earlier history was not supplied."},7]}""",
                ),
            ),
        )
        assertEquals(listOf("workspace:demo", "workspace:two"), done.accountIds)
        assertEquals("2030-01-01T00:00:00.000Z", done.accessEndsAt)
        assertEquals(listOf("History is partial"), done.notices.map { it.title })
        assertEquals(listOf("one"), SignInRecord.from(json("""{"state":"completed","resolvedAccountId":"one"}"""))?.accountIds)
    }

    @Test
    fun `reads codes out of what is pasted`() {
        assertEquals(SignInAddress.Pasted.Code("4/ab c"), SignInAddress.codeIn(" https://x.example.com/cb?state=1&code=4%2Fab+c "))
        assertEquals(SignInAddress.Pasted.Code("4/abc"), SignInAddress.codeIn("4/abc"))
        assertEquals(SignInAddress.Pasted.Code("4/a+c"), SignInAddress.codeIn("4%2Fa+c"))
        assertEquals(SignInAddress.Pasted.Problem.EMPTY, SignInAddress.codeIn("  "))
        assertEquals(SignInAddress.Pasted.Problem.NO_CODE_IN_ADDRESS, SignInAddress.codeIn("https://x.example.com/cb?state=1"))
        assertEquals(SignInAddress.Pasted.Problem.NOT_A_CODE, SignInAddress.codeIn("two words"))
        assertEquals(SignInAddress.Pasted.Problem.UNDECODABLE, SignInAddress.codeIn("abc%zz"))
    }

    // The calls

    private fun client(vararg replies: String): SourceSetupClient {
        replies.forEach { server.enqueue(MockResponse().setBody(it)) }
        return SourceSetupClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "omn_example"))
    }

    private fun sent() = server.takeRequest().let { it to json(it.body.readUtf8()) }

    @Test
    fun `offers are read tolerantly`() = runBlocking {
        val offers = client(
            """{"items":[
              {"id":"notes-synth","name":"Example Notes","description":"Notes","provider":{"id":"example","name":"Example"},
               "authType":"oauth","hasAuthFlow":true,"multiDeviceMode":"a-new-mode","experimental":true,
               "devices":[{"id":"dev-a","name":"Studio"}],
               "params":[{"name":"path","label":"Folder","type":"path","scope":"member","required":true},{"label":"no name"}],
               "settings":[{"name":"path","kind":"path","label":"Folder"},{"name":"limit","kind":"number","label":"Limit","hostCheck":true}],
               "frameworkSettings":[{"name":"syncInterval","kind":"number","label":"Every"}]},
              {"id":"old","name":"Old"},
              {"name":"nameless"}]}""",
        ).sourceOffers()
        assertEquals(listOf("notes-synth", "old"), offers.map { it.id })
        assertEquals(setOf("path"), offers[0].memberNames)
        assertEquals(setOf("limit"), offers[0].hostCheckedSettings)
        assertEquals(1, offers[0].params.size)
        assertEquals(2, offers[0].settings?.size)
        assertNull(offers[1].settings)
        assertEquals("Old", offers[1].provider.name)
        assertEquals("/admin/source-descriptors", server.takeRequest().path)
    }

    @Test
    fun `requests carry what the gateway reads`() = runBlocking {
        val client = client("""{"flowId":"f 1"}""", "{}", """{"valid":false,"error":"No such folder"}""", "{}", "{}")
        val flow = client.startSignIn(SignInRequest("a", "d", accountId = "me"))
        assertEquals("f 1", flow)
        val start = sent().second
        assertEquals(JsonPrimitive("me"), start["accountId"])
        assertFalse("params" in start)
        assertEquals(JsonArray(listOf("redirect", "code", "qr", "fields", "widget", "wait").map(::JsonPrimitive)), start["renders"])
        client.answerSignIn(flow, "q", mapOf("code" to "1"))
        val (answer, body) = sent()
        assertEquals("/admin/auth-flows/f%201/answer", answer.path)
        assertEquals(json("""{"challengeId":"q","answer":{"code":"1"}}"""), body)
        assertEquals(ValueVerdict(false, "No such folder"), client.check("path", "", "a", "d"))
        server.takeRequest()
        client.joinSource("a:b", "d", emptyMap())
        assertFalse("memberConfig" in sent().second)
        client.changeMemberParams("a:b", "d", mapOf("path" to "~/x"))
        val (change, override) = sent()
        assertEquals("PATCH", change.method)
        assertEquals(json("""{"configOverride":{"params":{"path":"~/x"}}}"""), override)
    }

    @Test
    fun `what a browser brought back is passed on, and nothing an older gateway would not know`() = runBlocking {
        val client = client("""{"flowId":"f"}""", """{"flowId":"f"}""", "{}", "{}", "{}", "{}", "{}")
        client.startSignIn(SignInRequest("example", "studio"))
        assertFalse("signInPage" in sent().second)
        client.startSignIn(SignInRequest("example", "studio", signInPage = true))
        assertEquals(JsonPrimitive(true), sent().second["signInPage"])
        client.sendSignInCode("f", "fictional")
        assertEquals(json("""{"code":"fictional"}"""), sent().second)
        client.sendSignInCode("f", "fictional", "read write")
        assertEquals(json("""{"code":"fictional","scope":"read write"}"""), sent().second)
        client.cancelSignIn("f")
        assertEquals(json("{}"), sent().second)
        client.cancelSignIn("f", SignInReturn.Refused(denied = true))
        assertEquals(json("""{"reason":"denied"}"""), sent().second)
        client.cancelSignIn("f", SignInReturn.Refused(denied = false))
        assertEquals(json("""{"reason":"failed"}"""), sent().second)
    }

    @Test
    fun `the gateway's own address comes from its configuration`() = runBlocking {
        assertEquals(
            "https://public.example.org",
            client("""{"config":{"gateway":{"publicBaseUrl":"https://public.example.org/"}}}""").gatewayOrigin(),
        )
        assertEquals(server.url("/").toString().trimEnd('/'), client("""{"config":{}}""").gatewayOrigin())
    }

    @Test
    fun `a guide of another shape is not shown`() {
        val content = """{"version":1,"title":"Install it","paragraphs":["Open the store."],
            "links":[{"label":"Store","url":"https://store.example.com/app"}],
            "translations":{"fr":{"title":"Installez-la","paragraphs":["Ouvrez la boutique."],"linkLabels":["Boutique"]}}}"""
        val guide = SourceSetupGuide.from("store", json(content), listOf("fr-FR"))
        assertEquals("Installez-la", guide?.title)
        assertEquals("Boutique", guide?.links?.single()?.label)
        assertEquals("Install it", SourceSetupGuide.from("store", json(content), listOf("de"))?.title)
        assertNull(SourceSetupGuide.from("store", json(content.replace("\"version\":1", "\"version\":2")), listOf("en")))
        assertFalse(SourceSetupGuide.isSafeWebAddress("http://store.example.com"))
        assertFalse(SourceSetupGuide.isSafeWebAddress("https://user@store.example.com"))
    }

    // A provider's own window

    private val nonce = "a".repeat(64)

    private fun window(frames: List<String> = listOf("https://link.example.com", "https://*.example.net")) = checkNotNull(
        SourceWidgetSession.open(
            "https://gateway.example.org:7600/".toHttpUrl(),
            SignInStep.Widget("example", mapOf("linkToken" to "</script>")),
            WidgetOrigins(frame = frames),
            nonce,
        ),
    )

    @Test
    fun `a window opens the gateway's page, over a secure connection only`() {
        assertEquals("https://gateway.example.org:7600/portal/native-widget.html", window().page.toString())
        assertTrue(window().script.contains(nonce))
        assertTrue(window().isGateway("https://gateway.example.org:7600/portal/x.js"))
        assertFalse(window().isGateway("https://gateway.example.org/portal/x.js"))
        assertNull(SourceWidgetSession.open("http://gateway.example.org/".toHttpUrl(), SignInStep.Widget("example"), WidgetOrigins()))
    }

    @Test
    fun `only a report carrying the window's nonce is taken`() {
        val result = """{"nonce":"$nonce","type":"result","token":"t","metadata":{"accounts":[1]}}"""
        assertEquals(SourceWidgetSession.Report.Result("t", json("""{"accounts":[1]}""")), window().report(result))
        assertEquals(SourceWidgetSession.Report.Left, window().report("""{"nonce":"$nonce","type":"exit"}"""))
        assertEquals(SourceWidgetSession.Report.Failed, window().report("""{"nonce":"$nonce","type":"error"}"""))
        assertNull(window().report(result.replace(nonce, "b".repeat(64))))
        assertNull(window().report(result.replace("\"t\"", "\"\"")))
        assertNull(window().report(result.replace("\"t\"", "\"${"t".repeat(SourceWidgetSession.TOKEN_LIMIT + 1)}\"")))
        assertNull(window().report("not json"))
    }

    @Test
    fun `a frame stays with the provider`() {
        val window = window()
        for (allowed in listOf("https://link.example.com/a?b=1", "https://cdn.example.net/x", "about:blank")) assertTrue(allowed, window.allowsFrame(allowed))
        for (refused in listOf(
            "http://link.example.com/a", "https://link.example.com:8443/a", "https://evil.example.org", "https://example.net/",
            "https://notexample.net/", "https://user@link.example.com/", "javascript:alert(1)",
        )) assertFalse(refused, window.allowsFrame(refused))
    }
}
