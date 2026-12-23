// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.PrivacyPolicyClient
import dev.omnesis.android.transport.dto.PrivacyPolicyDeletion
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Privacy policies and the approval hook, against a live gateway. */
class PrivacyPoliciesLiveE2ETest {
    private lateinit var admin: AdminClient
    private lateinit var policies: PrivacyPolicyClient

    @Before
    fun setUp() {
        val live = LiveGateway.open()
        admin = AdminClient(live.http)
        policies = PrivacyPolicyClient(live.http)
    }

    private suspend fun family(id: String) = admin.privacyPolicyFamilies().firstOrNull { it.id == id }

    @Test
    fun aPolicyIsMadeEditedRestoredAndDeleted() = runBlocking<Unit> {
        val templates = policies.templates()
        assertEquals(1, templates.count { it.isDefault })
        assertTrue(templates.all { it.id.isNotBlank() && it.name.isNotBlank() && it.description.isNotBlank() })
        val before = admin.privacyPolicyFamilies().map { it.id }.toSet()

        val created = policies.create("Fictional workshop", templates.first().id)
        val id = (admin.privacyPolicyFamilies().map { it.id } - before).single()
        assertTrue(created.policy.isNotBlank())
        assertEquals("Fictional workshop", family(id)?.name)
        assertEquals(1, family(id)?.currentVersion)
        assertEquals(PrivacyPolicyDeletion.Allowed, family(id)?.deletion)

        policies.rename(id, "Riverside workshop")
        assertEquals("Riverside workshop", family(id)?.name)

        val text = created.policy + "\nNever share the fictional guest list.\n"
        val saved = policies.save(id, text, created.revision)
        assertNotEquals(created.revision, saved.revision)
        assertEquals(text.trim(), saved.policy.trim())
        val stale = failure<GatewayException.ServerError> { policies.save(id, "Overwritten", created.revision) }
        assertEquals(409, stale.status)

        val restored = policies.restore(id, version = 1, expectedRevision = saved.revision)
        assertEquals(created.policy, restored.policy)
        val history = policies.history(id)
        assertEquals(listOf(3, 2, 1), history.versions.map { it.familyVersion })
        assertEquals(1, history.versions.first().restoredFromVersion)
        assertTrue(history.versions.all { it.revision.isNotBlank() && it.createdAt != null })
        assertNull(history.pageInfo.nextBeforeVersion)
        val firstPage = policies.history(id, limit = 1)
        assertEquals(listOf(2), policies.history(id, firstPage.pageInfo.nextBeforeVersion, limit = 1).versions.map { it.familyVersion })
        assertEquals(text.trim(), policies.versionText(id, 2).trim())

        val known = admin.privacyPolicyFamilies().map { it.id }.toSet()
        policies.duplicate(id, "Riverside copy")
        val copy = (admin.privacyPolicyFamilies().map { it.id } - known).single()
        policies.delete(copy)
        policies.delete(id)
        assertEquals(before, admin.privacyPolicyFamilies().filter { it.archivedAt == null }.map { it.id }.toSet())
    }

    @Test
    fun aPolicyInUseSaysWhyItCannotBeDeleted() = runBlocking<Unit> {
        val used = admin.privacyPolicyFamilies().first { it.affectedGrantIds.isNotEmpty() }
        assertTrue((used.deletion as PrivacyPolicyDeletion.Blocked).reason.isNotBlank())
        assertEquals(409, failure<GatewayException.ServerError> { policies.delete(used.id) }.status)
    }

    @Test
    fun theApprovalHookIsSetRotatedAndTurnedOff() = runBlocking<Unit> {
        assertFalse(policies.approvalHook().enabled)
        val saved = policies.saveApprovalHook("https://hooks.example.com/decide", publicKey = null, noPasskey)
        assertTrue(saved.enabled)
        assertTrue(saved.bearerToken.isNotBlank())
        assertEquals("https://hooks.example.com/decide", policies.approvalHook().url)
        val rotated = policies.rotateApprovalHook(noPasskey)
        assertNotEquals(saved.bearerToken, rotated.bearerToken)
        policies.disableApprovalHook()
        assertFalse(policies.approvalHook().enabled)
    }
}
