// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.ApprovalHookGrant
import dev.omnesis.android.transport.dto.ApprovalHookSettings
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.PrivacyPolicyDocument
import dev.omnesis.android.transport.dto.PrivacyPolicyHistoryPage
import dev.omnesis.android.transport.dto.PrivacyPolicyTemplate
import dev.omnesis.android.transport.dto.PrivacyPolicyTemplatesPage
import dev.omnesis.android.transport.dto.PrivacyPolicyVersionEnvelope
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.GatewayStepUp
import dev.omnesis.android.transport.http.JSON_MEDIA
import dev.omnesis.android.transport.http.StepUpConfirm
import dev.omnesis.android.transport.http.decodeBody
import dev.omnesis.android.transport.http.deleteSegments
import dev.omnesis.android.transport.http.getPrivateJson
import dev.omnesis.android.transport.http.postJsonSegments
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * Changing privacy policies, and the approval hook that may decide their held approvals. Mirrors
 * the iOS `PrivacyClient+Policies` and `PrivacyClient+ApprovalHook`.
 *
 * Writes that change a policy's text carry the revision they were based on, so the gateway refuses
 * one made against a text that has changed (409 `PRIVACY_POLICY_CONFLICT`). Saving the hook and
 * rotating its credential need the owner's passkey where the gateway holds one; turning it off
 * never does.
 */
class PrivacyPolicyClient(private val http: GatewayHttp) {
    @Serializable
    private data class CreateBody(val name: String, val templateId: String)

    @Serializable
    private data class NameBody(val name: String)

    @Serializable
    private data class TextBody(val policy: String, val expectedRevision: String)

    @Serializable
    private data class RestoreBody(val version: Int, val expectedRevision: String)

    @Serializable
    private data class HookBody(val url: String, val publicKey: String? = null)

    suspend fun templates(): List<PrivacyPolicyTemplate> =
        http.getPrivateJson<PrivacyPolicyTemplatesPage>(listOf("admin", "privacy", "policy", "templates")).templates

    suspend fun create(name: String, templateId: String): PrivacyPolicyDocument =
        http.postJsonSegments(POLICIES, CreateBody(name, templateId))

    /** Copies a policy's current text into a new policy that then changes on its own. */
    suspend fun duplicate(id: String, name: String): PrivacyPolicyDocument =
        http.postJsonSegments(POLICIES + id + "fork", NameBody(name))

    suspend fun rename(id: String, name: String): PrivacyPolicyDocument = patch(id, NameBody(name))

    suspend fun save(id: String, policy: String, expectedRevision: String): PrivacyPolicyDocument =
        patch(id, TextBody(policy, expectedRevision))

    suspend fun delete(id: String) = http.deleteSegments(POLICIES + id)

    suspend fun history(id: String, beforeVersion: Int? = null, limit: Int = HISTORY_PAGE): PrivacyPolicyHistoryPage =
        http.getPrivateJson(
            POLICIES + id + "history",
            buildMap {
                put("limit", limit.toString())
                beforeVersion?.let { put("beforeVersion", it.toString()) }
            },
        )

    /** The text one saved version held. */
    suspend fun versionText(id: String, version: Int): String =
        http.getPrivateJson<PrivacyPolicyVersionEnvelope>(POLICIES + id + "history" + version.toString()).version.policy

    /** Copies an earlier version's text into a new current version. */
    suspend fun restore(id: String, version: Int, expectedRevision: String): PrivacyPolicyDocument =
        http.postJsonSegments(POLICIES + id + "restore", RestoreBody(version, expectedRevision))

    suspend fun approvalHook(): ApprovalHookSettings = http.getPrivateJson(HOOK)

    suspend fun saveApprovalHook(url: String, publicKey: String?, confirm: StepUpConfirm): ApprovalHookGrant {
        val body = OmnesisJson.encodeToString(HookBody(url, publicKey)).toRequestBody(JSON_MEDIA)
        val request = http.newRequest(http.urlForSegments(HOOK)).put(body).build()
        return decodeBody(GatewayStepUp(http, confirm).send(request))
    }

    suspend fun rotateApprovalHook(confirm: StepUpConfirm): ApprovalHookGrant {
        val request = http.newRequest(http.urlForSegments(HOOK + "rotate")).post(ByteArray(0).toRequestBody()).build()
        return decodeBody(GatewayStepUp(http, confirm).send(request))
    }

    suspend fun disableApprovalHook() = http.deleteSegments(HOOK)

    private suspend inline fun <reified B> patch(id: String, body: B): PrivacyPolicyDocument {
        val payload = OmnesisJson.encodeToString(body).toRequestBody(JSON_MEDIA)
        return decodeBody(http.execute(http.newRequest(http.urlForSegments(POLICIES + id)).patch(payload).build()))
    }

    private companion object {
        val POLICIES = listOf("admin", "privacy", "policies")
        val HOOK = listOf("admin", "privacy", "approval-hook")
        const val HISTORY_PAGE = 50
    }
}
