// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import dev.omnesis.android.transport.dto.OmnesisJson
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases every implementation of the return rules answers alike. */
class SignInReturnTest {
    private val vectors = OmnesisJson.parseToJsonElement(
        checkNotNull(javaClass.classLoader?.getResource("wire-fixtures/sign-in-return.json")).readText(),
    ).jsonObject

    private fun JsonObject.text(name: String): String? = getValue(name).jsonPrimitive.contentOrNull

    private fun cases(value: kotlinx.serialization.json.JsonElement?): List<JsonObject> =
        checkNotNull(value).jsonArray.map { it.jsonObject }.also { assertTrue(it.isNotEmpty()) }

    private fun plan(json: JsonObject) =
        CatchPlan(json.text("host")!!, json.getValue("port").jsonPrimitive.int, json.text("path")!!, json.text("state")!!)

    /** What was read, in the words of the vectors. */
    private fun shown(back: SignInReturn?): JsonObject = JsonObject(
        when (back) {
            null -> mapOf("kind" to JsonPrimitive("ignored"))
            is SignInReturn.Refused -> mapOf("kind" to JsonPrimitive("refused"), "denied" to JsonPrimitive(back.denied))
            is SignInReturn.Code -> listOfNotNull(
                "kind" to JsonPrimitive("code"),
                "code" to JsonPrimitive(back.code),
                back.scope?.let { "scope" to JsonPrimitive(it) },
            ).toMap()
        },
    )

    @Test
    fun `finds where a redirect can be caught`() {
        for (case in cases(vectors["plans"])) {
            val expected = case.getValue("plan").takeUnless { it is JsonNull }?.let { plan(it.jsonObject) }
            assertEquals(case.text("name"), expected, SignInReturns.catchPlan(case.text("url")!!))
        }
    }

    @Test
    fun `takes this sign-in's redirect and nothing else`() {
        val returns = vectors.getValue("returns").jsonObject
        val plan = plan(returns.getValue("plan").jsonObject)
        for (case in cases(returns["requests"])) {
            val back = SignInReturns.read(plan, case.text("method")!!, case.text("host"), case.text("target")!!)
            assertEquals(case.text("name"), case.getValue("result").jsonObject, shown(back))
        }
    }

    @Test
    fun `opens a sign-in page only where one can be`() {
        for (case in cases(vectors["starts"])) {
            assertEquals(
                case.text("name"),
                case.text("start"),
                SignInReturns.signInPageStart(case.text("page")!!, case.text("url")!!, case.text("to")!!),
            )
        }
    }

    @Test
    fun `an address that opens the app counts only for the sign-in it names`() {
        val url = "https://accounts.example.com/authorize?state=s-1&redirect_uri=https%3A%2F%2Fsignin.example.com%2Freturn"
        fun read(address: String) = SignInReturns.readAppAddress(url, address)
        val code = read("omnesis://sign-in?code=4%2F0Ab%2Bc&state=s-1&scope=read+write") as SignInReturn.Code
        assertEquals("4/0Ab+c", code.code)
        assertEquals("read write", code.scope)
        assertTrue((read("omnesis://sign-in?error=access_denied&state=s-1") as SignInReturn.Refused).denied)
        for (address in listOf(
            "omnesis://sign-in?code=abc&state=other",
            "omnesis://sign-in?code=abc",
            "omnesis://sign-in?code=abc&state=s-1&state=s-1",
            "omnesis://sign-in?state=s-1",
            "omnesis://sign-in",
            "omnesis://sign-in.example.com?code=abc&state=s-1",
            "omnesis://tasks?code=abc&state=s-1",
        )) {
            assertNull(address, read(address))
        }
    }

    @Test
    fun `only a question the gateway takes a code for, and lets come back, can be caught`() {
        val url = "https://accounts.example.com/authorize?state=s-1&redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fcb"
        fun page(via: String, expectsAnswer: Boolean = true, catchable: Boolean = true) = SignInStep.of(
            SignInRecord(
                "awaiting",
                pendingChallenge = SignInRecord.Pending(
                    "q", SignInChallenge("redirect", url = url, via = via, catchable = catchable), expectsAnswer,
                ),
            ),
            acceptsAuthCode = false,
        ) as SignInStep.Page
        assertEquals(3000, page("loopback").catchPlan?.port)
        assertNull(page("loopback", expectsAnswer = false).catchPlan)
        assertNull(page("loopback", catchable = false).catchPlan)
        assertNull(page("gateway").catchPlan)

        val announced = SignInStep.of(SignInRecord("awaiting", authUrl = url), acceptsAuthCode = true) as SignInStep.Page
        assertTrue(announced.finishesOnCollector)
        assertNull(announced.catchPlan)
    }
}
