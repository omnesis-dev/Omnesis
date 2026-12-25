// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.access.accessAuthorizationIdentity
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.ApprovalHookGrant
import dev.omnesis.android.transport.dto.ApprovalHookSettings
import dev.omnesis.android.transport.dto.PrivacyPolicyDocument
import dev.omnesis.android.transport.dto.PrivacyPolicyFamilySummary
import dev.omnesis.android.transport.dto.PrivacyPolicyHistoryPage
import dev.omnesis.android.transport.dto.PrivacyPolicyTemplate
import kotlinx.coroutines.CancellationException
import javax.inject.Inject

/** What the policy screens ask of the paired gateway. */
interface PrivacyPolicyGateway {
    /** The gateway's address: an unsaved draft belongs to one gateway's policy. */
    val address: String

    /** Whether the gateway takes policy changes from this phone. */
    suspend fun editability(): PrivacyPolicyEditability

    suspend fun policy(id: String): PrivacyPolicyDocument
    suspend fun families(): List<PrivacyPolicyFamilySummary>
    suspend fun overview(): AccessOverview
    suspend fun templates(): List<PrivacyPolicyTemplate>
    suspend fun create(name: String, templateId: String): PrivacyPolicyDocument
    suspend fun save(id: String, policy: String, expectedRevision: String): PrivacyPolicyDocument
    suspend fun rename(id: String, name: String): PrivacyPolicyDocument
    suspend fun duplicate(id: String, name: String): PrivacyPolicyDocument
    suspend fun delete(id: String)
    suspend fun history(id: String, beforeVersion: Int?): PrivacyPolicyHistoryPage
    suspend fun versionText(id: String, version: Int): String
    suspend fun restore(id: String, version: Int, expectedRevision: String): PrivacyPolicyDocument
}

/** What the approval hook screen asks of the paired gateway. */
interface ApprovalHookGateway {
    suspend fun read(): ApprovalHookSettings
    suspend fun save(url: String, publicKey: String?): ApprovalHookGrant
    suspend fun rotate(): ApprovalHookGrant
    suspend fun disable()
}

/** The gateway a screen was opened against: after pairing with another one, its requests are refused here. */
private class OpenedSession(private val session: SessionManager) {
    private val opened by lazy { session.requireSession().pairing.accessAuthorizationIdentity() }

    fun current(): SessionManager.GatewaySession = session.requireSession().also {
        check(it.pairing.accessAuthorizationIdentity() == opened) { "Gateway pairing changed" }
    }
}

class SessionPrivacyPolicyGateway @Inject constructor(private val session: SessionManager) : PrivacyPolicyGateway {
    private val opened = OpenedSession(session)
    private val policies get() = opened.current().policies
    private val admin get() = opened.current().admin

    override val address: String get() = opened.current().pairing.url

    /** Asked of the gateway itself when the session has not heard yes, so an updated gateway is noticed. */
    override suspend fun editability(): PrivacyPolicyEditability {
        if (session.ownerActionsAvailable.value) return PrivacyPolicyEditability.ALLOWED
        return try {
            if (opened.current().gateway.status().ownerActions) PrivacyPolicyEditability.ALLOWED
            else PrivacyPolicyEditability.NEEDS_UPDATE
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            PrivacyPolicyEditability.UNKNOWN
        }
    }

    override suspend fun policy(id: String) = admin.privacyPolicyFamily(id)
    override suspend fun families() = admin.privacyPolicyFamilies()
    override suspend fun overview() = admin.accessOverview()
    override suspend fun templates() = policies.templates()
    override suspend fun create(name: String, templateId: String) = policies.create(name, templateId)
    override suspend fun save(id: String, policy: String, expectedRevision: String) = policies.save(id, policy, expectedRevision)
    override suspend fun rename(id: String, name: String) = policies.rename(id, name)
    override suspend fun duplicate(id: String, name: String) = policies.duplicate(id, name)
    override suspend fun delete(id: String) = policies.delete(id)
    override suspend fun history(id: String, beforeVersion: Int?) = policies.history(id, beforeVersion)
    override suspend fun versionText(id: String, version: Int) = policies.versionText(id, version)
    override suspend fun restore(id: String, version: Int, expectedRevision: String) =
        policies.restore(id, version, expectedRevision)
}

class SessionApprovalHookGateway @Inject constructor(
    session: SessionManager,
    private val stepUpBrowser: StepUpBrowser,
) : ApprovalHookGateway {
    private val opened = OpenedSession(session)
    private val policies get() = opened.current().policies

    override suspend fun read() = policies.approvalHook()
    override suspend fun save(url: String, publicKey: String?) =
        policies.saveApprovalHook(url, publicKey, stepUpBrowser::confirm)
    override suspend fun rotate() = policies.rotateApprovalHook(stepUpBrowser::confirm)
    override suspend fun disable() = policies.disableApprovalHook()
}
