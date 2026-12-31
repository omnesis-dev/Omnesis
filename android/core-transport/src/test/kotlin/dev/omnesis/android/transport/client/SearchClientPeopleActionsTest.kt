// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.CreateMergeRuleBody
import dev.omnesis.android.transport.dto.DocumentPeople
import dev.omnesis.android.transport.dto.DocumentPerson
import dev.omnesis.android.transport.dto.MergeCandidatesResponse
import dev.omnesis.android.transport.dto.MergeRuleGroup
import dev.omnesis.android.transport.dto.MergeRuleSide
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.PersonDetail
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Wire contract for the owner's identity, person merge rules and the merge judge. All data is invented. */
class SearchClientPeopleActionsTest {

    private lateinit var server: MockWebServer

    @Before fun setUp() { server = MockWebServer(); server.start() }

    @After fun tearDown() { server.shutdown() }

    private fun client() = SearchClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))

    private fun json(body: String) = MockResponse().setBody(body)

    private suspend fun failure(block: suspend () -> Unit): Throwable? = try {
        block()
        null
    } catch (error: Exception) {
        error
    }

    @Test
    fun self_candidate_decodes_an_offer_and_its_absence() = runTest {
        server.enqueue(json("""{"candidate":{"email":"maya.reeves@example.com","sourceId":"mail:maya"}}"""))
        assertEquals("maya.reeves@example.com", client().selfCandidate()?.email)
        assertEquals("/admin/self/candidate", server.takeRequest().path)

        server.enqueue(json("""{"candidate":null}"""))
        assertNull(client().selfCandidate())
    }

    @Test
    fun choosing_self_puts_the_email() = runTest {
        server.enqueue(json("""{"personId":"p1","email":"maya.reeves@example.com"}"""))
        assertEquals("p1", client().setSelf("maya.reeves@example.com").personId)
        val request = server.takeRequest()
        assertEquals("PUT", request.method)
        assertEquals("/admin/self", request.path)
        assertEquals("""{"email":"maya.reeves@example.com"}""", request.body.readUtf8())
    }

    @Test
    fun choosing_self_tells_an_older_gateway_from_a_refusal() = runTest {
        server.enqueue(MockResponse().setResponseCode(404))
        assertTrue(failure { client().setSelf("maya.reeves@example.com") } is GatewayException.NotFound)

        server.enqueue(
            MockResponse().setResponseCode(409)
                .setBody("""{"error":"This setting is managed for this gateway.","code":"MANAGED_SETTING"}"""),
        )
        val refused = failure { client().setSelf("maya.reeves@example.com") } as GatewayException.ServerError
        assertEquals(409, refused.status)
        assertEquals("This setting is managed for this gateway.", refused.body)
    }

    @Test
    fun person_rules_ask_for_resolved_people_and_forward_the_cursor() = runTest {
        server.enqueue(
            json(
                """{"rules":[{"id":"r1","kind":"user","sideA":{"aliasType":"email","alias":"maya.reeves@example.com"},
                   "sideB":{"aliasType":"phone","alias":"+1 (555) 010-0142"},"winnerSide":"a"}],
                   "pageInfo":{"hasMore":true,"limit":100,"nextCursor":"next/rules"}}""",
            ),
        )
        val page = client().personMergeRules("p1", cursor = "a b")
        assertEquals("r1", page.rules.single().id)
        assertEquals("next/rules", page.pageInfo?.nextCursor)
        assertEquals("/people/p1/merge-rules?resolve=1&limit=100&cursor=a%20b", server.takeRequest().path)

        server.enqueue(json("""{"rules":[]}"""))
        assertNull(client().personMergeRules("p1").pageInfo)
    }

    @Test
    fun creating_a_rule_posts_both_sides_and_ignores_the_answer() = runTest {
        server.enqueue(json("""{"id":"r1","unexpected":true}"""))
        client().createMergeRule(
            CreateMergeRuleBody(
                sideA = MergeRuleSide("email", "maya.reeves@example.com"),
                sideB = MergeRuleSide("phone", "+1 (555) 010-0142"),
                winnerSide = "b",
                reason = "Work and mobile",
            ),
        )
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/people/merge-rules", request.path)
        assertEquals(
            OmnesisJson.parseToJsonElement(
                """{"sideA":{"aliasType":"email","alias":"maya.reeves@example.com"},
                   "sideB":{"aliasType":"phone","alias":"+1 (555) 010-0142"},"winnerSide":"b","reason":"Work and mobile"}""",
            ),
            OmnesisJson.parseToJsonElement(request.body.readUtf8()),
        )
    }

    @Test
    fun deleting_a_rule_and_a_group_use_their_own_routes() = runTest {
        server.enqueue(json("""{"ok":true}"""))
        client().deleteMergeRule("r1")
        server.takeRequest().let { assertEquals("DELETE /people/merge-rules/r1", "${it.method} ${it.path}") }

        server.enqueue(json("""{"ok":true}"""))
        client().deleteMergeRuleGroup("g1")
        server.takeRequest().let { assertEquals("DELETE /people/merge-rules/group/g1", "${it.method} ${it.path}") }
    }

    @Test
    fun merge_decision_decodes_a_capture_and_a_kept_copy() = runTest {
        server.enqueue(
            json("""{"input":{"availability":"available","request":{"state":"x"},"response":{"answers":{}},"error":null}}"""),
        )
        val captured = client().mergeDecision("d1")
        assertEquals("available", captured.input?.availability)
        assertNotNull(captured.input?.request)
        assertEquals("/people/merge-judge/decisions/d1", server.takeRequest().path)

        server.enqueue(
            json("""{"input":{"availability":"expired"},"retained":{"request":{"state":"x"},"requestFidelity":"redacted"}}"""),
        )
        assertEquals("redacted", client().mergeDecision("d1").retained?.requestFidelity)

        server.enqueue(MockResponse().setResponseCode(404))
        assertTrue(failure { client().mergeDecision("d1") } is GatewayException.NotFound)
    }

    @Test
    fun a_candidate_carries_its_opinion_and_a_bad_judgement_costs_only_itself() {
        val page = OmnesisJson.decodeFromString<MergeCandidatesResponse>(
            """{"items":[
              {"id":"c1","adjudicationVerdict":"unsure","adjudicationReason":"Same name, different companies",
               "judgement":{"id":"d1","lane":"a-lane-from-the-future","score":0.4}},
              {"id":"c2","judgement":{"lane":7,"score":"high"}},
              {"id":"c3","judgement":"none"},
              {"id":"c4","judgement":null},
              {"id":"c5"}
            ]}""",
        )
        assertEquals(listOf("c1", "c2", "c3", "c4", "c5"), page.items.map { it.id })
        assertEquals("a-lane-from-the-future", page.items[0].judgement?.lane)
        assertTrue(page.items.drop(1).all { it.judgement == null && it.adjudicationVerdict == null })
    }

    @Test
    fun a_rule_group_decodes_with_and_without_judgements() {
        val group = OmnesisJson.decodeFromString<MergeRuleGroup>(
            """{"key":"k","sources":[
              {"ruleId":"r1","alias":"a@example.com","aliasType":"email","judgement":{"id":"d1","lane":"merge","enforced":true}},
              {"ruleId":"r2","alias":"b@example.com","aliasType":"email"}
            ]}""",
        )
        assertEquals("merge", group.sources[0].judgement?.lane)
        assertNull(group.sources[1].judgement)
    }

    @Test
    fun lifetime_direction_scores_are_absent_on_an_older_gateway() {
        val old = OmnesisJson.decodeFromString<PersonDetail>("""{"id":"p1","interactionScore":0.4}""")
        assertNull(old.inboundScore)
        assertNull(old.outboundScore)
    }

    @Test
    fun people_on_documents_are_asked_for_together() = runTest {
        server.enqueue(MockResponse().setBody("""{"docs":{
            "d1":{"people":[{"personId":"p1","canonicalName":"Maya Reeves","role":"sender","isSelf":true},{"personId":"p2"}],"total":6},
            "d2":{}}}"""))
        val people = client().documentPeople(listOf("d1", "d2"))
        assertEquals(DocumentPeople(listOf(DocumentPerson("p1", "Maya Reeves", isSelf = true)), 6), people["d1"])
        assertEquals(DocumentPeople(), people["d2"])
        val request = server.takeRequest()
        assertEquals("/documents/people-bulk", request.path)
        assertEquals("""{"ids":["d1","d2"]}""", request.body.readUtf8())
        assertTrue(client().documentPeople(emptyList()).isEmpty())
        assertEquals(1, server.requestCount)
    }

    @Test
    fun people_on_more_documents_than_one_request_takes_are_asked_for_in_turns() = runTest {
        server.enqueue(MockResponse().setBody("""{"docs":{"d0":{"total":1}}}"""))
        server.enqueue(MockResponse().setBody("""{"docs":{"d209":{"total":2}}}"""))
        val people = client().documentPeople((0 until 210).map { "d$it" })
        assertEquals(setOf("d0", "d209"), people.keys)
        assertEquals(200, server.takeRequest().body.readUtf8().split(",").size)
        assertEquals(10, server.takeRequest().body.readUtf8().split(",").size)
    }
}
