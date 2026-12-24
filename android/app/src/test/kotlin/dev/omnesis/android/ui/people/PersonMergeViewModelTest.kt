// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.CreateMergeRuleBody
import dev.omnesis.android.transport.dto.MergeRule
import dev.omnesis.android.transport.dto.MergeRuleSide
import dev.omnesis.android.transport.dto.MergedFromPerson
import dev.omnesis.android.transport.dto.PersonAlias
import dev.omnesis.android.transport.dto.PersonDetail
import dev.omnesis.android.transport.dto.PersonSummary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PersonMergeViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    @Before fun setUp() { Dispatchers.setMain(dispatcher) }
    @After fun tearDown() { Dispatchers.resetMain() }

    private fun person(id: String, name: String, vararg aliases: Pair<String, String>) = PersonDetail(
        id = id, canonicalName = name,
        aliases = aliases.mapIndexed { index, (type, alias) -> PersonAlias(id = "$id-$index", aliasType = type, alias = alias) },
    )

    private val maya = person("p1", "Maya Reeves", "name" to "Maya R.", "phone" to "+1 (555) 010-0142", "email" to "maya.reeves@example.com")
    private val mobile = person("p2", "Maya (mobile)", "phone" to "+1 (555) 010-0143")

    private inner class Gateway : PersonMergeGateway {
        val people = mutableMapOf("p1" to maya, "p2" to mobile)
        var rules: () -> List<MergeRule> = { emptyList() }
        var onCreate: () -> Unit = {}
        var onDelete: (String) -> Unit = {}
        val searches = mutableListOf<String>()
        val created = mutableListOf<CreateMergeRuleBody>()
        var personReads = 0
        override suspend fun person(id: String): PersonDetail { personReads++; return people.getValue(id) }
        override suspend fun rules(personId: String) = rules()
        override suspend fun search(query: String): List<PersonSummary> {
            searches += query
            return listOf(PersonSummary(id = "p1", canonicalName = "Maya Reeves"), PersonSummary(id = "p2", canonicalName = "Maya (mobile)"))
        }
        override suspend fun create(body: CreateMergeRuleBody) { onCreate(); created += body }
        override suspend fun deleteRule(id: String) = onDelete(id)
    }

    private fun rule(id: String) = MergeRule(
        id = id, kind = "user",
        sideA = MergeRuleSide("email", "maya.reeves@example.com"),
        sideB = MergeRuleSide("phone", "+1 (555) 010-0143"),
        winnerSide = "a",
    )

    @Test
    fun the_strongest_alias_keys_a_rule() {
        assertEquals(MergeRuleSide("email", "maya.reeves@example.com"), bestMergeAlias(maya))
        assertEquals(MergeRuleSide("phone", "+1 (555) 010-0143"), bestMergeAlias(mobile))
        val handle = person("p3", "Jamie Lopez", "handle" to "jamie")
        val fallback = bestMergeAlias(handle)!!
        assertEquals(MergeRuleSide("name", "Jamie Lopez"), fallback)
        assertTrue(isFallbackAlias(handle, fallback))
        val named = person("p4", "Jamie Lopez", "name" to "Jamie")
        assertFalse(isFallbackAlias(named, bestMergeAlias(named)!!))
        assertNull(bestMergeAlias(person("p5", "")))
    }

    @Test
    fun typing_searches_once_it_pauses_and_leaves_this_person_out() = runTest(dispatcher) {
        val gateway = Gateway()
        val vm = PersonMergeViewModel(gateway, "p1")
        vm.openPicker()
        vm.onPickerQuery("ma")
        advanceTimeBy(100)
        vm.onPickerQuery("maya ")
        advanceUntilIdle()
        assertEquals(listOf("maya"), gateway.searches)
        assertEquals(listOf("p2"), vm.state.value.picker?.results?.map { it.id })
        vm.onPickerQuery("")
        assertTrue(vm.state.value.picker!!.results.isEmpty())
        assertFalse(vm.state.value.picker!!.searching)
    }

    private fun kotlinx.coroutines.test.TestScope.choose(vm: PersonMergeViewModel) {
        vm.openPicker()
        vm.select(PersonSummary(id = "p2", canonicalName = "Maya (mobile)"))
        advanceUntilIdle()
    }

    @Test
    fun a_merge_waits_until_the_identities_join_and_then_reloads() = runTest(dispatcher) {
        val gateway = Gateway()
        val vm = PersonMergeViewModel(gateway, "p1")
        choose(vm)
        vm.setKeepTarget(true)
        vm.setReason("  Work and mobile ")
        vm.create(maya)
        advanceTimeBy(1_500)
        assertEquals(PersonMergeState.Progress.APPLYING, vm.state.value.progress)
        assertNull(vm.state.value.picker)
        gateway.people["p1"] = maya.copy(mergedInto = "p2")
        gateway.rules = { listOf(rule("r1")) }
        advanceUntilIdle()
        val state = vm.state.value
        assertNull(state.progress)
        assertNull(state.notice)
        assertEquals(1, state.revision)
        assertEquals(listOf("r1"), state.rules.map { it.id })
        val body = gateway.created.single()
        assertEquals("b", body.winnerSide)
        assertEquals("Work and mobile", body.reason)
        assertEquals("maya.reeves@example.com", body.sideA.alias)
    }

    @Test
    fun a_merge_that_has_not_joined_yet_says_so_rather_than_claiming_it_did() = runTest(dispatcher) {
        val vm = PersonMergeViewModel(Gateway(), "p1")
        choose(vm)
        vm.create(maya)
        advanceUntilIdle()
        assertEquals(PersonMergeState.Notice.StillApplying, vm.state.value.notice)
        assertEquals(1, vm.state.value.revision)
    }

    @Test
    fun a_refused_merge_keeps_the_picker_open_with_the_reason() = runTest(dispatcher) {
        val gateway = Gateway().apply { onCreate = { throw GatewayException.Forbidden() } }
        val vm = PersonMergeViewModel(gateway, "p1")
        choose(vm)
        vm.create(maya)
        advanceUntilIdle()
        val picker = vm.state.value.picker!!
        assertTrue(picker.error is GatewayException.Forbidden)
        assertFalse(picker.creating)
        assertNotNull(picker.target)
        assertNull(vm.state.value.progress)
        assertEquals(0, vm.state.value.revision)
    }

    @Test
    fun removing_a_rule_waits_for_the_split() = runTest(dispatcher) {
        val gateway = Gateway().apply { rules = { listOf(rule("r1")) } }
        val merged = maya.copy(mergedFrom = listOf(MergedFromPerson(id = "p2", canonicalName = "Maya (mobile)")))
        gateway.people["p1"] = merged
        val vm = PersonMergeViewModel(gateway, "p1")
        advanceUntilIdle()
        vm.deleteRule("r1", merged)
        advanceTimeBy(1_500)
        assertEquals(PersonMergeState.Progress.UPDATING, vm.state.value.progress)
        gateway.people["p1"] = maya
        gateway.rules = { emptyList() }
        advanceUntilIdle()
        assertNull(vm.state.value.progress)
        assertTrue(vm.state.value.rules.isEmpty())
        assertEquals(1, vm.state.value.revision)
    }

    @Test
    fun removing_a_rule_that_joins_nobody_does_not_wait() = runTest(dispatcher) {
        val gateway = Gateway().apply { rules = { listOf(rule("r1")) } }
        val vm = PersonMergeViewModel(gateway, "p1")
        advanceUntilIdle()
        vm.deleteRule("r1", maya)
        advanceUntilIdle()
        assertEquals(0, gateway.personReads)
        assertEquals(1, vm.state.value.revision)
    }

    @Test
    fun a_failed_removal_keeps_the_rule_and_says_so() = runTest(dispatcher) {
        val gateway = Gateway().apply {
            rules = { listOf(rule("r1")) }
            onDelete = { throw GatewayException.NotFound() }
        }
        val vm = PersonMergeViewModel(gateway, "p1")
        advanceUntilIdle()
        vm.deleteRule("r1", maya)
        advanceUntilIdle()
        val notice = vm.state.value.notice as PersonMergeState.Notice.DeleteFailed
        assertTrue(notice.error is GatewayException.NotFound)
        assertEquals(listOf("r1"), vm.state.value.rules.map { it.id })
        assertNull(vm.state.value.progress)
    }

    @Test
    fun a_gateway_that_cannot_list_rules_shows_none() = runTest(dispatcher) {
        val gateway = Gateway().apply { rules = { throw GatewayException.NotFound() } }
        val vm = PersonMergeViewModel(gateway, "p1")
        advanceUntilIdle()
        assertEquals(PersonMergeState(), vm.state.value)
    }
}
