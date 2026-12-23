// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.DeviceForgetImpact
import dev.omnesis.android.transport.dto.DeviceForgetData
import dev.omnesis.android.transport.dto.CloudRelayConnectBody
import dev.omnesis.android.transport.dto.CloudRelayManaging
import dev.omnesis.android.transport.dto.CloudRelayStatus
import dev.omnesis.android.transport.dto.DeviceEnrollmentPolicyBody
import dev.omnesis.android.transport.dto.GatewayPairingApproving
import dev.omnesis.android.transport.dto.GatewayPairingApprovalRequest
import dev.omnesis.android.transport.dto.GatewayPairingApprovals
import dev.omnesis.android.transport.dto.GatewayPairingApprovalDecision
import dev.omnesis.android.transport.dto.GatewayAccountPairingConfig
import dev.omnesis.android.transport.dto.GatewayPairingApprovalCeremonyRequest
import dev.omnesis.android.transport.dto.GatewayPairingPasskeyApproval
import dev.omnesis.android.transport.dto.GatewayPasskeyCeremony
import dev.omnesis.android.transport.dto.GatewayPasskeyLocation
import dev.omnesis.android.transport.dto.TailscaleJoinApproving
import dev.omnesis.android.transport.dto.TailscaleJoinDecisionBody
import dev.omnesis.android.transport.dto.TailscaleJoinDecisionResult
import dev.omnesis.android.transport.dto.TailscaleJoinRequest
import dev.omnesis.android.transport.dto.TailscaleJoinRequests
import dev.omnesis.android.transport.PermissionHealthSnapshot
import dev.omnesis.android.transport.ResyncNotOffered
import dev.omnesis.android.transport.ResyncStep
import dev.omnesis.android.transport.SourceMultiDeviceMode
import dev.omnesis.android.transport.SourceModeTransitionNotConfirmed
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.ActivateModelBody
import dev.omnesis.android.transport.dto.AccessAuthorizationDecision
import dev.omnesis.android.transport.dto.AccessAuthorizationLookupBody
import dev.omnesis.android.transport.dto.AccessAuthorizationLookupEnvelope
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.AssignCapabilityBody
import dev.omnesis.android.transport.dto.BackendConfig
import dev.omnesis.android.transport.dto.BackendConfigPatch
import dev.omnesis.android.transport.dto.BackendProbeResult
import dev.omnesis.android.transport.dto.CapabilityVerdict
import dev.omnesis.android.transport.dto.CancelDownloadBody
import dev.omnesis.android.transport.dto.CancelDownloadReply
import dev.omnesis.android.transport.dto.CodexBackendStatus
import dev.omnesis.android.transport.dto.CodexCancelLoginResult
import dev.omnesis.android.transport.dto.CodexLoginFlow
import dev.omnesis.android.transport.dto.CodexLoginFlowEnvelope
import dev.omnesis.android.transport.dto.CodexRemoveResult
import dev.omnesis.android.transport.dto.CreatePairingBody
import dev.omnesis.android.transport.dto.CreateSourceBody
import dev.omnesis.android.transport.dto.CreateTokenBody
import dev.omnesis.android.transport.dto.DeleteAllResponse
import dev.omnesis.android.transport.dto.DecisionModelBody
import dev.omnesis.android.transport.dto.DecisionProbeBody
import dev.omnesis.android.transport.dto.DecisionProbeResult
import dev.omnesis.android.transport.dto.DecisionVerifyResult
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.DictationConfigPatch
import dev.omnesis.android.transport.dto.InstallModelBody
import dev.omnesis.android.transport.dto.InstallModelReply
import dev.omnesis.android.transport.dto.MintedToken
import dev.omnesis.android.transport.dto.ModelCredentialEntry
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.ModelBehaviorValues
import dev.omnesis.android.transport.dto.SaveModelBehaviorBody
import dev.omnesis.android.transport.dto.PairAddressesBody
import dev.omnesis.android.transport.dto.PairingAddressPlan
import dev.omnesis.android.transport.dto.OkResponse
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.Page
import dev.omnesis.android.transport.dto.PairQrBody
import dev.omnesis.android.transport.dto.PairQrResponse
import dev.omnesis.android.transport.dto.PatchSourceBody
import dev.omnesis.android.transport.dto.PendingPairing
import dev.omnesis.android.transport.dto.PrivacyApprovalDetail
import dev.omnesis.android.transport.dto.PrivacyApprovalEnvelope
import dev.omnesis.android.transport.dto.PrivacyApprovalResolution
import dev.omnesis.android.transport.dto.PrivacyApprovalsPage
import dev.omnesis.android.transport.dto.DirectAuditEventDetail
import dev.omnesis.android.transport.dto.DirectAuditEventEnvelope
import dev.omnesis.android.transport.dto.DirectAuditSessionEventsResponse
import dev.omnesis.android.transport.dto.DirectAuditSessionsResponse
import dev.omnesis.android.transport.dto.PrivacyAuditEventPage
import dev.omnesis.android.transport.dto.PrivacyConversationDetail
import dev.omnesis.android.transport.dto.PrivacyConversationEnvelope
import dev.omnesis.android.transport.dto.PrivacyExchangeFeedPage
import dev.omnesis.android.transport.dto.PrivacyExchangePresentationPage
import dev.omnesis.android.transport.dto.PrivacyPolicyDocument
import dev.omnesis.android.transport.dto.PrivacyPolicyFamiliesPage
import dev.omnesis.android.transport.dto.PrivacyPolicyFamilySummary
import dev.omnesis.android.transport.dto.PrivacyReviewerHealth
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalDetail
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalEnvelope
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalsEnvelope
import dev.omnesis.android.transport.dto.PrivacySubscriptionDetail
import dev.omnesis.android.transport.dto.PrivacySubscriptionEnvelope
import dev.omnesis.android.transport.dto.PrivacySubscriptionFiringPage
import dev.omnesis.android.transport.dto.RecentModelsResponse
import dev.omnesis.android.transport.dto.SerializedDescriptor
import dev.omnesis.android.transport.dto.SetModelCredentialsBody
import dev.omnesis.android.transport.dto.DirectFcmPushRegistrationBody
import dev.omnesis.android.transport.dto.PushPlan
import dev.omnesis.android.transport.dto.RelayPushConsentBody
import dev.omnesis.android.transport.dto.RelayPushRegistrationBody
import dev.omnesis.android.transport.dto.InternalSource
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SourceActionAnswer
import dev.omnesis.android.transport.dto.SourceMemberBody
import dev.omnesis.android.transport.dto.SourceResyncBody
import dev.omnesis.android.transport.dto.SourceMembershipResponse
import dev.omnesis.android.transport.dto.SourceMetaEntry
import dev.omnesis.android.transport.dto.SourceInventory
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.SourceResponse
import dev.omnesis.android.transport.dto.SourceResyncOutcome
import dev.omnesis.android.transport.dto.SourceSettingsChange
import dev.omnesis.android.transport.dto.SourceSettingsChangeResult
import dev.omnesis.android.transport.dto.SourceSettingsView
import dev.omnesis.android.transport.dto.SourceSyncOutcome
import dev.omnesis.android.transport.dto.SourceSyncStatus
import dev.omnesis.android.transport.dto.SystemInfo
import dev.omnesis.android.transport.dto.TokenRecord
import dev.omnesis.android.transport.dto.SubscriptionApprovalDecisionBody
import dev.omnesis.android.transport.dto.SubscriptionTaskConfirmation
import dev.omnesis.android.transport.dto.VerifyBackendBody
import dev.omnesis.android.transport.http.putJsonSegments
import dev.omnesis.android.transport.sourcesetup.SourceSetupClient
import dev.omnesis.android.transport.sourcesetup.SourceSetupGateway
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.decodeBody
import dev.omnesis.android.transport.http.delete
import dev.omnesis.android.transport.http.deleteJson
import dev.omnesis.android.transport.http.deleteSegments
import dev.omnesis.android.transport.http.getJson
import dev.omnesis.android.transport.http.getPrivateJson
import dev.omnesis.android.transport.http.getRaw
import dev.omnesis.android.transport.http.patchJson
import dev.omnesis.android.transport.http.post
import dev.omnesis.android.transport.http.postEmpty
import dev.omnesis.android.transport.http.postEmptySegments
import dev.omnesis.android.transport.http.postJson
import dev.omnesis.android.transport.http.postJsonSegments
import dev.omnesis.android.transport.http.postReadJsonSegments
import dev.omnesis.android.transport.http.postJsonSegmentsDiscarding
import dev.omnesis.android.transport.http.putJson
import dev.omnesis.android.transport.http.GatewayStepUp
import dev.omnesis.android.transport.http.JSON_MEDIA
import dev.omnesis.android.transport.http.StepUpConfirm
import dev.omnesis.android.transport.http.getBytes
import okhttp3.RequestBody.Companion.toRequestBody
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import dev.omnesis.android.transport.dto.AccessCapability
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.transport.dto.AccessLevelUpdateBody
import dev.omnesis.android.transport.dto.AccessLevelReply
import dev.omnesis.android.transport.dto.AccessWatchApproval
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Admin surface (sources, descriptors, sync status, devices) plus the mutating source
 * actions. Mirrors the iOS `AdminClient` routes/shapes exactly.
 */
class AdminClient(internal val http: GatewayHttp) : GatewayPairingApproving, CloudRelayManaging, TailscaleJoinApproving {
    /** The agents connected to the gateway and the hosts some of them call for. */
    val connections = AccessConnectionsClient(http)

    override suspend fun tailscaleJoinRequests(): List<TailscaleJoinRequest> =
        http.getPrivateJson<TailscaleJoinRequests>(listOf("admin", "tailscale", "join-requests")).requests

    override suspend fun decideTailscaleJoin(id: String, approve: Boolean): String =
        http.postJsonSegments<TailscaleJoinDecisionBody, TailscaleJoinDecisionResult>(
            listOf("admin", "tailscale", "join-requests", id, "decision"),
            TailscaleJoinDecisionBody(approve),
        ).status

    override suspend fun pairingApprovalRequests(): List<GatewayPairingApprovalRequest> = pairingApprovals().items

    override suspend fun pairingApprovals(): GatewayPairingApprovals = http.getJson("admin/cloud-pairing/requests")

    override suspend fun decidePairingApproval(requestId: String, approve: Boolean, trustSignIn: Boolean) {
        http.postJson<GatewayPairingApprovalDecision, OkResponse>(
            "admin/cloud-pairing/decision",
            GatewayPairingApprovalDecision(requestId, approve, trustSignIn.takeIf { it }),
        )
    }

    /**
     * A gateway without the feature or without an origin of its own offers no ceremony; neither is
     * an error. Nor is one with no confirmed passkey (a Google-only owner) or a security lock on:
     * its page would only refuse, so the plain approval stays the way (defect 6.1).
     */
    override suspend fun pairingPasskeyLocation(): GatewayPasskeyLocation? =
        try {
            http.getJson<GatewayAccountPairingConfig>("devices/account/config").takeIf { it.passkeyApproval }?.gatewayPasskey
        } catch (_: GatewayException.NotFound) {
            null
        }

    override fun approvalPage(requestId: String): String? {
        if (!UUID_PATTERN.matches(requestId) || http.baseUrl.scheme != "https") return null
        return http.baseUrl.newBuilder().encodedPath("/portal/approve").query(null).fragment(requestId).build().toString()
    }

    override suspend fun pairingApprovalCeremony(requestId: String): GatewayPasskeyCeremony =
        http.postJson("devices/account/approval/options", GatewayPairingApprovalCeremonyRequest(requestId))

    override suspend fun approvePairingWithPasskey(requestId: String, proof: JsonObject, trustSignIn: Boolean) {
        http.postJson<GatewayPairingPasskeyApproval, OkResponse>(
            "devices/account/approval",
            GatewayPairingPasskeyApproval(requestId, proof, trustSignIn.takeIf { it }),
        )
    }

    override suspend fun cloudRelayStatus(signup: Boolean): CloudRelayStatus =
        http.getJson("admin/cloud-relay", if (signup) mapOf("signup" to "1") else emptyMap())

    override suspend fun connectCloudRelay(intent: String, invite: String?): CloudRelayStatus =
        http.postJson("admin/cloud-relay/connect", CloudRelayConnectBody(termsAccepted = true, intent = intent, invite = invite))

    override suspend fun cancelCloudRelayConnect(): CloudRelayStatus = http.postEmpty("admin/cloud-relay/connect/cancel")

    override suspend fun cloudRelayOperation(operation: String): CloudRelayStatus =
        http.postEmpty("admin/cloud-relay/$operation")

    override suspend fun setCloudRelayEnrollmentPolicy(policy: String): CloudRelayStatus =
        http.putJson("admin/cloud-relay/enrollment", DeviceEnrollmentPolicyBody(policy))

    /** Adding sources, and signing in to one again. [languages] is the phone's own, first choice first. */
    fun sourceSetup(languages: () -> List<String> = { emptyList() }): SourceSetupGateway = SourceSetupClient(http, languages)

    suspend fun lab(): dev.omnesis.android.transport.dto.LabSnapshot = http.getJson("admin/lab")

    suspend fun setLabFeature(id: String, enabled: Boolean): dev.omnesis.android.transport.dto.LabSnapshot =
        http.putJsonSegments(listOf("admin", "lab", id), dev.omnesis.android.transport.dto.SetLabFeatureBody(enabled))

    /**
     * Resolve a pending MCP request only after the owner supplies its short code. The reply
     * also names the access the client already holds, when the gateway recognises it.
     */
    suspend fun lookupAccessAuthorization(code: String): AccessAuthorizationLookupEnvelope =
        http.postJson(
            "admin/access/authorizations/lookup",
            AccessAuthorizationLookupBody(code),
        )

    /**
     * Resolve a pending request the overview already named, without its code. The reply has
     * the shape of the code lookup; a request that is unknown or no longer pending is a 404.
     */
    suspend fun lookupAccessAuthorizationById(id: String): AccessAuthorizationLookupEnvelope =
        http.getPrivateJson(listOf("admin", "access", "authorizations", id))

    /** Authority choices available to a paired owner approving an MCP request. */
    suspend fun createAccessLevel(body: dev.omnesis.android.transport.dto.AccessLevelCreateBody) =
        http.postJson<dev.omnesis.android.transport.dto.AccessLevelCreateBody, dev.omnesis.android.transport.dto.AccessLevelReply>("admin/access/levels", body).level

    suspend fun updateAccessLevel(
        id: String,
        body: AccessLevelUpdateBody,
        previouslyWatching: Boolean = false,
    ): AccessLevelSummary {
        val update = body.forGateway()
        val wire = OmnesisJson.encodeToJsonElement(AccessLevelUpdateBody.serializer(), update).jsonObject
        // Omit the default on older gateways. A deliberate revocation alongside another edit
        // must be distinguishable from an older editor accidentally dropping the permission.
        val payload = if (previouslyWatching) {
            val rules = wire.getValue("rules").jsonArray.mapIndexed { index, row ->
                val rule = update.rules[index]
                if (rule.capability == AccessCapability.ANSWER && rule.watches == AccessWatchApproval.OFF) {
                    JsonObject(row.jsonObject + ("watches" to JsonPrimitive(AccessWatchApproval.OFF.wire)))
                } else row
            }
            JsonObject(wire + ("rules" to JsonArray(rules)))
        } else wire
        return http.patchJson<JsonObject, AccessLevelReply>("admin/access/levels/${pathEncode(id)}", payload).level
    }

    /** `DELETE /admin/access/levels/{id}`. The gateway refuses a level that connections or integrations use with `level-in-use`. */
    suspend fun deleteAccessLevel(id: String) = http.deleteSegments(listOf("admin", "access", "levels", id))

    /** `GET /admin/access/source-filters/{sourceId}`: what the account's filter can match on, field by field. */
    suspend fun filterEditor(sourceId: String): dev.omnesis.android.transport.dto.FilterEditor =
        http.getPrivateJson(listOf("admin", "access", "source-filters", sourceId))

    /** One page of a field's choices: a search with [query], or the children of [parentId] in [device]'s tree. */
    suspend fun filterOptions(
        sourceId: String, field: String, query: String = "", parentId: String? = null, device: String? = null, cursor: String? = null,
    ): dev.omnesis.android.transport.dto.FilterOptions {
        suspend fun read(related: Boolean): dev.omnesis.android.transport.dto.FilterOptions =
            http.getPrivateJson(listOf("admin", "access", "source-filters", sourceId, "options"), buildMap {
                if (related) put("includeRelatedRefs", "true")
                put("field", field); put("q", query)
                parentId?.let { put("parentId", it) }; device?.let { put("device", it) }; cursor?.let { put("cursor", it) }
            })
        return try { read(true) } catch (error: GatewayException.ServerError) {
            // Older gateways reject only the unknown opt-in; never hide another refusal.
            val detail = listOfNotNull(error.body, error.detail?.toString()).joinToString(" ")
            if (error.status != 400 || error.code != "VALIDATION_ERROR" ||
                !detail.contains("includeRelatedRefs") || !detail.contains("Unrecognized key", ignoreCase = true)) throw error
            read(false)
        }
    }

    suspend fun filterPreview(policy: dev.omnesis.android.transport.dto.SourceFilter): dev.omnesis.android.transport.dto.FilterPreview =
        http.postReadJsonSegments(listOf("admin", "access", "source-filters", policy.sourceId, "preview"), dev.omnesis.android.transport.dto.FilterPreviewBody(policy))

    suspend fun filterUnchecked(policy: dev.omnesis.android.transport.dto.SourceFilter, after: String? = null): dev.omnesis.android.transport.dto.FilterUncheckedRecords =
        http.postReadJsonSegments(listOf("admin", "access", "source-filters", policy.sourceId, "unchecked"), dev.omnesis.android.transport.dto.FilterUncheckedBody(policy, after))

    /** The gateway's reading of a typed phone number, email or domain: the canonical address, or the sentence to show. */
    suspend fun checkFilterIdentifier(type: String, value: String): dev.omnesis.android.transport.dto.FilterIdentifierCheck =
        http.postReadJsonSegments(listOf("admin", "access", "source-filters", "identifiers"), dev.omnesis.android.transport.dto.FilterIdentifierBody(type, value))

    /** `GET /admin/documents/{id}/filter-details`: what a filter sees of the document. */
    suspend fun documentFilterDetails(documentId: String): dev.omnesis.android.transport.dto.DocumentFilterDetails =
        http.getPrivateJson(listOf("admin", "documents", documentId, "filter-details"))

    /** `GET /admin/documents/{id}/access`: every access level, with whether its Answer and Direct can read the document. */
    suspend fun documentAccess(documentId: String): dev.omnesis.android.transport.dto.DocumentAccessAudit =
        http.getPrivateJson(listOf("admin", "documents", documentId, "access"))

    suspend fun accessOverview(): AccessOverview = http.getPrivateJson(listOf("admin", "access"))

    /** Approve or deny a pending MCP authorization request. */
    suspend fun decideAccessAuthorization(id: String, decision: AccessAuthorizationDecision) {
        http.postJsonSegmentsDiscarding(
            listOf("admin", "access", "authorizations", id, "decision"),
            decision.toWireJson(),
            query = mapOf("sourceFilterReview" to "1"),
        )
    }

    /**
     * The source-descriptor registry that drives all generic, source-agnostic rendering:
     * the union across every online collector, so it is the same whether one host or
     * several are connected. (`admin/sources/descriptors` is one collector's registry
     * and refuses to pick when more than one is online.)
     */
    suspend fun descriptors(): List<SerializedDescriptor> =
        http.getJson<Page<SerializedDescriptor>>("admin/source-descriptors").items

    suspend fun sources(): List<SourceRecord> =
        http.getJson<Page<SourceRecord>>("admin/sources").items

    /**
     * Registered sources plus the gateway-internal ones (`internalSources`
     * on the same envelope) in a single fetch. A gateway that predates the
     * field decodes to no internal sources.
     */
    suspend fun sourcesAndInternal(): Pair<List<SourceRecord>, List<InternalSource>> {
        val envelope = sourceInventory()
        return envelope.items to envelope.internalSources.filter { it.id.isNotBlank() }
    }

    suspend fun sourceInventory(): SourceInventory = http.getJson("admin/sources")

    /** Retained tombstones include completed cleanup; old gateways advertise none. */
    suspend fun sourcesToWithdraw(deviceId: String?): List<String> {
        val snapshot = sourceInventory()
        // A detached phone leaves an extant logical row with authoritative
        // membership. An absent row alone is never removal evidence.
        val detached = snapshot.items.filter {
            deviceId != null && !it.hosts(deviceId)
        }.map { it.id }
        return (snapshot.removedSourceIds + detached).distinct()
    }

    suspend fun syncStatus(): List<SourceSyncStatus> =
        http.getJson<Page<SourceSyncStatus>>("admin/sync/status").items

    /** One source's authoritative live-or-persisted status. */
    suspend fun syncStatus(sourceId: String): SourceSyncStatus =
        http.getJson("admin/sync/status/$sourceId")

    suspend fun devices(): List<DeviceRecord> =
        http.getJson<Page<DeviceRecord>>("admin/devices").items

    /**
     * `GET /admin/tokens?deviceId=` — the credentials minted for one device.
     * Mirrors the token child-rows nested under each device in the portal's
     * devices page.
     */
    suspend fun tokens(deviceId: String): List<TokenRecord> =
        http.getJson<Page<TokenRecord>>("admin/tokens", mapOf("deviceId" to deviceId)).items

    /**
     * `POST /admin/tokens` — mint a new credential for a device. The raw token
     * value is in the response and can't be re-fetched (the gateway stores only
     * its hash). The app uses it for its own narrow `push:claim` credential;
     * operator-issued credentials come from the CLI.
     */
    suspend fun createToken(deviceId: String, scopes: List<String>, name: String? = null): MintedToken =
        http.postJson<CreateTokenBody, MintedToken>(
            "admin/tokens",
            CreateTokenBody(deviceId = deviceId, scopes = scopes, name = name),
        )

    /** `DELETE /admin/tokens/:id` — revoke one credential; discards `{ok:true}`. */
    suspend fun revokeToken(id: String) = http.delete("admin/tokens/$id")

    /**
     * `DELETE /admin/devices/:id` — revoke a device and every token it holds. The
     * row and the sources it hosts stay, marked revoked, so the same device can be
     * paired again and adopt them.
     */
    suspend fun revokeDevice(id: String) = http.delete("admin/devices/$id")

    /** Current source impact, fenced by the subsequent request's fingerprint. */
    suspend fun forgetDeviceImpact(id: String): DeviceForgetImpact =
        http.getJson("admin/devices/$id/forget-impact")

    /** No disposition retains the legacy no-sources-only operation. */
    suspend fun forgetDevice(id: String, data: DeviceForgetData? = null, impactFingerprint: String? = null) =
        http.delete("admin/devices/$id", buildMap {
            put("forget", "true")
            data?.let { put("data", it.wireValue) }
            impactFingerprint?.let { put("impactFingerprint", it) }
        })

    /**
     * `POST /admin/devices/pair` — mint a one-time pairing code (~10-min TTL)
     * carrying the kind's canonical scopes. The new device exchanges it for a
     * real token via the public `POST /devices/pair`. Returns the code + its expiry.
     * [confirm] runs the owner's passkey confirmation when the gateway asks for it.
     */
    suspend fun createPairing(
        kind: String,
        repairDeviceId: String? = null,
        name: String? = null,
        accessLevelId: String? = null,
        confirm: StepUpConfirm? = null,
    ): PendingPairing {
        val body = CreatePairingBody(kind, repairDeviceId, name, accessLevelId)
        if (confirm == null) return http.postJson("admin/devices/pair", body)
        val request = http.newRequest(http.urlFor("admin/devices/pair"))
            .post(OmnesisJson.encodeToString(CreatePairingBody.serializer(), body).toRequestBody(JSON_MEDIA))
            .build()
        return decodeBody(GatewayStepUp(http, confirm).send(request))
    }

    /**
     * `POST /admin/devices/pair-qr` — encode the pairing payload server-side so
     * every client shares the versioned TLS trust contract. Automatic policy
     * uses system trust for configured public origins and leaf pinning elsewhere.
     */
    suspend fun buildPairQr(pairingCode: String, gatewayUrl: String): String {
        suspend fun request(trustMode: String?): String =
            http.postJson<PairQrBody, PairQrResponse>(
                "admin/devices/pair-qr",
                PairQrBody(pairingCode = pairingCode, gatewayUrl = gatewayUrl, trustMode = trustMode),
            ).qrPayload
        return try {
            request("auto")
        } catch (e: GatewayException.ServerError) {
            if (e.status != 400 || e.code != "VALIDATION_ERROR") throw e
            // Older gateways predate the auto policy. Omission retains their
            // V2/V3 leaf-pinned compatibility path.
            request(null)
        }
    }

    /**
     * `POST /admin/devices/pair-addresses` — every address the phone behind a pending
     * code could pair with, judged by the gateway for that phone, with its recommendation.
     */
    suspend fun pairAddresses(pairingCode: String): PairingAddressPlan =
        http.postJson("admin/devices/pair-addresses", PairAddressesBody(pairingCode))

    /** Per-source display metadata (icons/labels/colors), keyed by sourceId and type. */
    suspend fun sourceMeta(): Map<String, SourceMetaEntry> =
        http.getJson("portal/source-meta.json")

    /**
     * `GET /admin/models` — the slice of the overview the mobile model-management
     * surface renders: the per-role display map, capability cards, resolved
     * per-role assignments (for the enabled / needs-attention / off state), and
     * the catalog + installed manifest + backend status (so the model picker can
     * offer the models the gateway already knows about).
     */
    suspend fun modelOverview(): ModelsOverview = http.getJson("admin/models")

    /** Save the catalog-backed inference controls for this capability's active model. */
    suspend fun saveModelBehavior(
        role: String,
        assignment: String,
        values: ModelBehaviorValues,
        expectedValues: ModelBehaviorValues? = null,
    ) {
        require(ROLE_SLUG.matches(role)) { "invalid capability role" }
        http.patchJson<SaveModelBehaviorBody, OkResponse>(
            "admin/models/behavior/$role",
            SaveModelBehaviorBody(assignment, values, expectedValues),
        )
    }

    /** Fetch one provider logo only through the paired gateway's cached SVG route. */
    /**
     * One of the agent logos the gateway's portal serves (`/portal/img/agents/<file>`), as bytes:
     * the apps carry no agent brand art of their own. [file] is one of [AGENT_LOGO_FILES].
     */
    suspend fun agentLogo(file: String): ByteArray {
        require(file in AGENT_LOGO_FILES) { "unknown agent logo" }
        val accept = if (file.endsWith(".png")) "image/png" else "image/svg+xml"
        return http.getBytes(listOf("portal", "img", "agents", file), accept)
    }

    suspend fun providerLogo(providerId: String): String {
        require(PROVIDER_SLUG.matches(providerId)) { "invalid provider id" }
        val url = http.urlForSegments(listOf("model-logos", "$providerId.svg"))
        return http.execute(http.newRequest(url).header("Accept", "image/svg+xml").get().build())
    }

    /**
     * `POST /admin/models/activate` — assign a catalog model (an installed local
     * GGUF, or an Anthropic API model) to a capability. `role` is the CATALOG
     * role ("embed"/"agent"/"transcribe"), matching the portal.
     */
    suspend fun activateModel(catalogId: String, role: String, capability: String? = null) {
        http.postJson<ActivateModelBody, OkResponse>(
            "admin/models/activate",
            ActivateModelBody(id = catalogId, role = role, capability = capability),
        )
    }

    /**
     * `GET /admin/models/recent/:capability` — the "Recently used" picker
     * entries for the capability being configured. Older gateways answer 404,
     * which callers treat as "no recent models" so the section hides.
     */
    suspend fun recentModels(capability: String): RecentModelsResponse =
        http.getJson("admin/models/recent/${pathEncode(capability)}")

    // --- Answer privacy boundary ---

    /**
     * `GET /admin/privacy/policies` — every policy family the gateway holds,
     * archived ones included, each with the grants whose answer release names
     * it. The default family is not marked here; `GET /admin/access` names it.
     */
    suspend fun privacyPolicyFamilies(): List<PrivacyPolicyFamilySummary> =
        http.getPrivateJson<PrivacyPolicyFamiliesPage>(listOf("admin", "privacy", "policies")).policies

    /**
     * `GET /admin/privacy/policies/{familyId}` — the document one named policy
     * family holds. A grant's answer release names a family, so showing the
     * policy an answer is judged under means asking for that family by id.
     */
    suspend fun privacyPolicyFamily(familyId: String): PrivacyPolicyDocument =
        http.getPrivateJson(listOf("admin", "privacy", "policies", familyId))

    /**
     * `GET /admin/privacy/approvals` — one page of the answer-approval queue,
     * newest first. The page carries an exact `totalCount` for the requested
     * status with expired rows excluded, so a caller that only needs the count
     * asks for a single row rather than walking the cursor. The gateway accepts
     * up to 500 rows per page.
     */
    suspend fun privacyApprovals(
        status: String = "pending",
        limit: Int = 50,
        cursor: String? = null,
    ): PrivacyApprovalsPage = http.getPrivateJson(
        listOf("admin", "privacy", "approvals"),
        buildMap {
            put("status", status)
            put("limit", limit.coerceIn(1, PRIVACY_APPROVALS_PAGE_MAX).toString())
            cursor?.let { put("cursor", it) }
        },
    )

    suspend fun privacyApproval(id: String): PrivacyApprovalDetail =
        http.getPrivateJson<PrivacyApprovalEnvelope>(
            listOf("admin", "privacy", "approvals", id),
        ).approval

    suspend fun approvePrivacyApproval(id: String): PrivacyApprovalResolution =
        http.postEmptySegments(listOf("admin", "privacy", "approvals", id, "approve"))

    suspend fun denyPrivacyApproval(id: String): PrivacyApprovalResolution =
        http.postEmptySegments(listOf("admin", "privacy", "approvals", id, "deny"))

    /** The Privacy landing feed: every exchange, newest first, across conversations. */
    suspend fun privacyExchangeFeed(
        limit: Int = 50,
        cursor: String? = null,
    ): PrivacyExchangeFeedPage = http.getPrivateJson(
        listOf("admin", "privacy", "exchanges"),
        buildMap {
            put("limit", limit.coerceIn(1, 100).toString())
            cursor?.let { put("cursor", it) }
        },
    )

    suspend fun privacyConversation(id: String): PrivacyConversationDetail =
        http.getPrivateJson<PrivacyConversationEnvelope>(
            listOf("admin", "privacy", "conversations", id),
        ).conversation

    suspend fun privacyConversationExchanges(
        conversationId: String,
        limit: Int = 50,
        cursor: String? = null,
        includeAgentTracesTaskId: String? = null,
    ): PrivacyExchangePresentationPage = http.getPrivateJson(
        listOf("admin", "privacy", "conversations", conversationId, "exchanges"),
        buildMap {
            put("limit", limit.coerceIn(1, 100).toString())
            cursor?.let { put("cursor", it) }
            includeAgentTracesTaskId?.takeIf { it.isNotBlank() }?.let {
                put("includeAgentTracesTaskId", it)
            }
        },
    )

    suspend fun privacyReviewerHealth(): PrivacyReviewerHealth =
        http.getPrivateJson(listOf("admin", "privacy", "reviewer-health"))

    suspend fun privacyConversationEvents(
        conversationId: String,
        limit: Int = 50,
        cursor: String? = null,
    ): PrivacyAuditEventPage = http.getPrivateJson(
        listOf("admin", "privacy", "conversations", conversationId, "events"),
        buildMap {
            put("limit", limit.coerceIn(1, 100).toString())
            cursor?.let { put("cursor", it) }
        },
    )

    suspend fun deletePrivacyConversation(id: String) {
        http.deleteSegments(listOf("admin", "privacy", "conversations", id))
    }

    // --- Direct audit transcript boundary ---

    /**
     * `GET /admin/privacy/direct/sessions` — transcript sessions, newest
     * first. Same admin posture as the Answer reads: the operator sees every
     * principal. A gateway from before this boundary answers 404 — callers
     * map that to an unsupported state, never to an empty list.
     */
    suspend fun directAuditSessions(limit: Int = 50) =
        http.getPrivateJson<DirectAuditSessionsResponse>(
            listOf("admin", "privacy", "direct", "sessions"),
            mapOf("limit" to limit.coerceIn(1, 100).toString()),
        ).sessions

    /** `GET /admin/privacy/direct/sessions/:id/events` — one session's calls, oldest first. */
    suspend fun directAuditSessionEvents(sessionId: String, limit: Int = 100) =
        http.getPrivateJson<DirectAuditSessionEventsResponse>(
            listOf("admin", "privacy", "direct", "sessions", sessionId, "events"),
            mapOf("limit" to limit.coerceIn(1, 100).toString()),
        ).events

    /** `GET /admin/privacy/direct/events/:eventId` — one call with its bounded payload. */
    suspend fun directAuditEvent(eventId: String): DirectAuditEventDetail =
        http.getPrivateJson<DirectAuditEventEnvelope>(
            listOf("admin", "privacy", "direct", "events", eventId),
        ).event

    /** `DELETE /admin/privacy/direct/sessions/:id` — delete a session with its transcript. */
    suspend fun deleteDirectAuditSession(sessionId: String) {
        http.deleteSegments(listOf("admin", "privacy", "direct", "sessions", sessionId))
    }

    /**
     * `GET /admin/privacy/subscription-approvals`. A null [status] lists every request, decided
     * or not, newest first, which is what the Audit timeline reads; the gateway's own default for
     * a missing status is its pending queue on releases that predate the full listing.
     */
    suspend fun privacySubscriptionApprovals(
        status: String? = "pending",
        limit: Int = 50,
        cursor: String? = null,
        appStepUp: Boolean = false,
    ): PrivacySubscriptionApprovalsEnvelope =
        http.getPrivateJson(
            listOf("admin", "privacy", "subscription-approvals"),
            buildMap {
                status?.let { put("status", it) }
                put("limit", limit.coerceIn(1, 50).toString())
                cursor?.let { put("cursor", it) }
            },
            if (appStepUp) GatewayStepUp.APP_HEADERS else emptyMap(),
        )

    /**
     * One watch request. With [appStepUp] (only where the gateway advertises
     * `watchApprovalStepUp`), it also carries whether approving will ask this app for the
     * passkey, which the gateway says on its list for an app that says it can confirm.
     */
    suspend fun privacySubscriptionApproval(id: String, appStepUp: Boolean = false): PrivacySubscriptionApprovalDetail {
        val envelope = http.getPrivateJson<PrivacySubscriptionApprovalEnvelope>(
            listOf("admin", "privacy", "subscription-approvals", id),
        )
        val approval = envelope.approval.requireTrustedSubscriptionApproval()
        val required = if (appStepUp) {
            runCatching { privacySubscriptionApprovals(limit = 1, appStepUp = true).stepUpRequired }.getOrNull()
        } else {
            null
        }
        return approval.copy(stepUpRequired = required ?: approval.stepUpRequired ?: envelope.stepUpRequired)
    }

    /**
     * Approve a watch request. [confirmTask] approves the Claude task its agent supplied in the
     * same decision; send it only for a request that shows a task waiting.
     *
     * A gateway may first ask for the owner's passkey (428 `STEP_UP_REQUIRED`), and asks an app
     * only when it says it can confirm (`X-Omnesis-App-Step-Up`). With [confirm] — pass it only
     * where the gateway advertises `watchApprovalStepUp` — the app says so, the confirmation runs
     * on the gateway's page and the approval is sent again ([GatewayStepUp]); without it the
     * request is the one an older app sends, and any refusal is thrown for the caller to explain.
     */
    suspend fun approvePrivacySubscription(
        id: String,
        confirmTask: Boolean = false,
        askGrantId: String? = null,
        confirm: StepUpConfirm? = null,
    ) {
        val body = OmnesisJson.encodeToString(
            SubscriptionApprovalDecisionBody.serializer(),
            SubscriptionApprovalDecisionBody(
                "approve",
                confirmTask = if (confirmTask) SubscriptionTaskConfirmation(askGrantId) else null,
            ),
        )
        val request = http.newRequest(
            http.urlForSegments(listOf("admin", "privacy", "subscription-approvals", id, "resolve")),
        ).apply { if (confirm != null) GatewayStepUp.APP_HEADERS.forEach { (name, value) -> header(name, value) } }
            .post(body.toRequestBody(JSON_MEDIA)).build()
        if (confirm == null) http.execute(request) else GatewayStepUp(http, confirm).send(request)
    }

    suspend fun denyPrivacySubscription(id: String) {
        http.postJsonSegments<SubscriptionApprovalDecisionBody, JsonElement>(
            listOf("admin", "privacy", "subscription-approvals", id, "resolve"),
            SubscriptionApprovalDecisionBody("deny"),
        )
    }

    suspend fun privacySubscription(id: String): PrivacySubscriptionDetail =
        http.getPrivateJson<PrivacySubscriptionEnvelope>(
            listOf("admin", "privacy", "subscriptions", id),
        ).subscription

    suspend fun revokePrivacySubscription(id: String): PrivacySubscriptionDetail =
        http.postEmptySegments<PrivacySubscriptionEnvelope>(
            listOf("admin", "privacy", "subscriptions", id, "revoke"),
        ).subscription

    suspend fun privacySubscriptionFirings(
        subscriptionId: String,
        limit: Int = 50,
        cursor: String? = null,
    ): PrivacySubscriptionFiringPage = http.getPrivateJson(
        listOf("admin", "privacy", "subscriptions", subscriptionId, "firings"),
        buildMap {
            put("limit", limit.coerceIn(1, 100).toString())
            cursor?.let { put("cursor", it) }
        },
    )

    suspend fun pushPlan(deviceId: String, appId: String): PushPlan =
        http.getJson(
            "admin/devices/$deviceId/push-plan",
            mapOf("platform" to "android", "appId" to appId),
        )

    suspend fun grantRelayPushConsent(deviceId: String, appId: String) {
        http.postJson<RelayPushConsentBody, OkResponse>(
            "admin/devices/$deviceId/push-relay-consent",
            RelayPushConsentBody(platform = "android", appId = appId),
        )
    }

    suspend fun setDirectFcmPushRegistration(
        deviceId: String,
        registrationToken: String,
        projectId: String,
    ) {
        http.postJson<DirectFcmPushRegistrationBody, OkResponse>(
            "admin/devices/$deviceId/push-registration",
            DirectFcmPushRegistrationBody(
                transport = "direct-fcm",
                registrationToken = registrationToken,
                projectId = projectId,
            ),
        )
    }

    suspend fun setRelayPushRegistration(
        deviceId: String,
        relayUrl: String,
        credential: String,
    ) {
        http.postJson<RelayPushRegistrationBody, OkResponse>(
            "admin/devices/$deviceId/push-registration",
            RelayPushRegistrationBody(
                transport = "relay",
                relayUrl = relayUrl,
                credential = credential,
            ),
        )
    }

    /**
     * `PATCH /admin/config` — assign or clear a capability via the generic config
     * patch the portal uses (`assignCapability`). `assignment` is the wire value
     * ("&lt;backendKey&gt;/&lt;model&gt;" for an HTTP-backend model, or null to
     * clear the assignment and use any fallback). Catalog models use [activateModel].
     */
    suspend fun assignCapability(role: String, assignment: String?) {
        val value: JsonElement = if (assignment == null) JsonNull else JsonPrimitive(assignment)
        http.patchJson<AssignCapabilityBody, OkResponse>(
            "admin/config",
            AssignCapabilityBody(AssignCapabilityBody.AssignInference(mapOf(role to value))),
        )
    }

    // --- Inference backends (mirror iOS AdminClient) ---

    /**
     * `PATCH /admin/config` — add, replace or change a backend (`inference.backends.<key>`),
     * exactly like the portal's backend form: its OpenAI-compatible API, its
     * decision API, or both, with one key. With [decisionModel] the Decision
     * model is assigned to the backend's decision API in the same merge patch;
     * [enableRemote] adds the operator's cloud-inference consent to it. The API
     * key in [config] is write-only; a null key keeps the stored one. The
     * caller validates `key` first; the gateway re-validates.
     */
    suspend fun saveBackend(
        key: String,
        config: BackendConfig,
        decisionModel: String? = null,
        enableRemote: Boolean = false,
    ) {
        http.patchJson<JsonObject, OkResponse>(
            "admin/config",
            BackendConfigPatch.saveBackend(key, config, decisionModel, enableRemote),
        )
    }

    /**
     * `PATCH /admin/config` — switch gateway dictation on or off.
     * A gateway-wide setting: it applies to every paired phone, and takes effect
     * with a runnable transcriber assigned.
     */
    suspend fun setTranscribeOnGateway(enabled: Boolean) {
        http.patchJson<DictationConfigPatch, OkResponse>(
            "admin/config",
            DictationConfigPatch.transcribeOnGateway(enabled),
        )
    }

    /**
     * `PATCH /admin/config` — choose whether a watch recording sent with one
     * button is routed by the gateway's decision model. A gateway-wide setting;
     * it takes effect with a decision model assigned (`watchCapture` on `/status`).
     */
    suspend fun setWatchDecisionGate(enabled: Boolean) {
        http.patchJson<DictationConfigPatch, OkResponse>(
            "admin/config",
            DictationConfigPatch.useDecisionGateForWatch(enabled),
        )
    }

    /**
     * `PATCH /admin/config` — remove a backend by setting its key to an
     * explicit `null` (mirrors the portal's `removeHttpBackend`; a missing key
     * is a no-op patch), clearing the Decision model in the same write when
     * [clearDecision] says it is assigned there.
     */
    suspend fun removeBackend(key: String, clearDecision: Boolean = false) {
        http.patchJson<JsonObject, OkResponse>(
            "admin/config",
            BackendConfigPatch.removeBackend(key, clearDecision),
        )
    }

    /**
     * `POST /admin/inference/backends/:key/probe` — re-probe a configured HTTP
     * backend. Reachability + the served-model list are refreshed server-side
     * (the cached status the next overview reads is updated in the same pass).
     */
    suspend fun probeBackend(key: String): BackendProbeResult =
        http.postEmpty("admin/inference/backends/$key/probe")

    /**
     * `POST /admin/inference/backends/:key/verify` — behaviorally confirm that
     * one of a backend's models can actually serve `role` (one of
     * embedder/agent/privacy-reviewer). Unlike the reachability probe, this
     * issues the role's minimal capability call (an embedding, a chat
     * completion, …) and reports the authoritative verdict. On-demand only —
     * never auto-issued per model on page load. `force` bypasses the gateway's
     * per-(backend, model, role) verdict cache. Returns the [CapabilityVerdict].
     */
    suspend fun verifyModel(
        key: String,
        model: String,
        role: String,
        force: Boolean = false,
    ): CapabilityVerdict =
        http.postJson<VerifyBackendBody, CapabilityVerdict>(
            "admin/inference/backends/$key/verify",
            VerifyBackendBody(model = model, role = role, force = force),
        )

    // --- Decision model (mirror the portal's decision setup) ---

    /** `PATCH /admin/config` — assign the Decision model to TypeSafe's `typesafe/<model>`. */
    suspend fun assignTypeSafeDecision(model: String, enableRemote: Boolean = false) {
        http.patchJson<JsonObject, OkResponse>(
            "admin/config",
            BackendConfigPatch.assignTypeSafe(model, enableRemote),
        )
    }

    /**
     * `PATCH /admin/config` — stop a backend serving decision models
     * (`decision: null`), keeping its OpenAI-compatible API, and clear the
     * Decision model in the same write when [clearAssignment] (it was assigned
     * there).
     */
    suspend fun disableBackendDecision(key: String, clearAssignment: Boolean) {
        http.patchJson<JsonObject, OkResponse>(
            "admin/config",
            BackendConfigPatch.disableDecision(key, clearAssignment),
        )
    }

    /** `POST /admin/inference/backends/:key/decision/probe` — the models a saved backend's decision server lists. */
    suspend fun probeBackendDecision(key: String): DecisionProbeResult =
        http.postEmptySegments(listOf("admin", "inference", "backends", key, "decision", "probe"))

    /** `POST /admin/inference/decision/probe` — the models an unsaved decision server lists. */
    suspend fun probeDecisionServer(body: DecisionProbeBody): DecisionProbeResult =
        http.postJson("admin/inference/decision/probe", body)

    /** `POST /admin/inference/backends/:key/decision/verify` — one invented test decision. */
    suspend fun verifyBackendDecision(key: String, model: String): DecisionVerifyResult =
        http.postJsonSegments(
            listOf("admin", "inference", "backends", key, "decision", "verify"),
            DecisionModelBody(model),
        )

    /** `POST /admin/inference/typesafe/verify` — the same test decision, on TypeSafe. */
    suspend fun verifyTypeSafeDecision(model: String): DecisionVerifyResult =
        http.postJson("admin/inference/typesafe/verify", DecisionModelBody(model))

    /** `POST /admin/inference/codex/refresh` — refresh Codex login/model status. */
    suspend fun refreshCodexBackend(): CodexBackendStatus =
        http.postEmpty("admin/inference/codex/refresh")

    /** `POST /admin/inference/codex/login` — start Codex's device-login flow. */
    suspend fun startCodexLogin(): CodexLoginFlow =
        http.postEmpty("admin/inference/codex/login")

    /** `GET /admin/inference/codex/login` — read the active Codex login flow. */
    suspend fun getCodexLogin(): CodexLoginFlow? =
        http.getJson<CodexLoginFlowEnvelope>("admin/inference/codex/login").flow

    /** `DELETE /admin/inference/codex/login` — cancel any active Codex login flow. */
    suspend fun cancelCodexLogin(): CodexCancelLoginResult =
        http.deleteJson("admin/inference/codex/login")

    /** `DELETE /admin/inference/codex` — log out Codex and clear Codex assignments. */
    suspend fun removeCodexBackend(): CodexRemoveResult =
        http.deleteJson("admin/inference/codex")

    // --- Model-provider credentials (mirror iOS AdminClient) ---

    /**
     * `GET /admin/model-credentials` — the gateway-host model-provider credential
     * registry (Anthropic API key today, more providers later). One row per
     * provider, each carrying its field spec + a `configured` bool. The secret
     * values themselves are never returned (the gateway only ever surfaces
     * `configured`), so nothing sensitive is decoded. The route returns a
     * `Page<ModelCredentialEntry>` with a sibling `hostname`; only the entries
     * are needed.
     */
    suspend fun modelCredentials(): List<ModelCredentialEntry> =
        http.getJson<Page<ModelCredentialEntry>>("admin/model-credentials").items

    /**
     * `POST /admin/model-credentials/:fileKey` — write a provider's credentials.
     * `fields` maps each spec field name to its value (e.g.
     * `{"apiKey": "sk-ant-…"}`). The values are write-only: sent here, never read
     * back or rendered (the registry only surfaces a `configured` bool), so
     * they're never logged. The gateway validates required fields + the per-field
     * pattern and re-evaluates model availability on success.
     */
    suspend fun setModelCredentials(fileKey: String, fields: Map<String, String>) {
        http.postJson<SetModelCredentialsBody, OkResponse>(
            "admin/model-credentials/$fileKey",
            SetModelCredentialsBody(fields),
        )
    }

    /**
     * `DELETE /admin/model-credentials/:fileKey` — clear a provider's credentials
     * (removes the credentials file). Idempotent.
     */
    suspend fun clearModelCredentials(fileKey: String) = http.delete("admin/model-credentials/$fileKey")

    // --- Local model lifecycle (mirror iOS AdminClient) ---

    /**
     * `GET /admin/system-info` — host capacity snapshot used for the local-model
     * "fit" badge (free RAM + free model-dir disk).
     */
    suspend fun systemInfo(): SystemInfo = http.getJson("admin/system-info")

    /**
     * `POST /admin/models/install` — start a GATEWAY-side GGUF download for the
     * catalog `id`. The file is downloaded on the gateway host (not the phone);
     * progress then shows up in the overview's `activeDownloads`, which the
     * local-model list polls while a download is in flight. Returns the
     * server-assigned download id.
     */
    suspend fun installModel(id: String): String =
        http.postJson<InstallModelBody, InstallModelReply>("admin/models/install", InstallModelBody(id)).downloadId

    /**
     * `POST /admin/models/cancel-download` — cancel the in-flight download for the
     * catalog `id` (the route keys by model id, not download id). Returns whether
     * a download was actually cancelled.
     */
    suspend fun cancelModelDownload(id: String): Boolean =
        http.postJson<CancelDownloadBody, CancelDownloadReply>("admin/models/cancel-download", CancelDownloadBody(id)).cancelled

    /**
     * `DELETE /admin/models/:id` — uninstall a downloaded local GGUF (the file is
     * deleted from the gateway host's models directory). The gateway rejects
     * removing a model currently assigned to a capability.
     */
    suspend fun uninstallModel(id: String) = http.delete("admin/models/$id")

    // --- Source actions (mirror iOS AdminClient) ---

    /**
     * `POST /admin/sources` — register a source row bound to a device. Idempotent: the
     * gateway re-uses an existing row for the same type+account. This is how a phone
     * claims a source it hosts itself (Health Connect here; Apple Health on iOS).
     */
    suspend fun createSource(
        type: String,
        accountId: String,
        deviceId: String,
        enabled: Boolean = true,
    ): SourceRecord = http.postJson<CreateSourceBody, SourceResponse>(
        "admin/sources",
        CreateSourceBody(type = type, accountId = accountId, deviceId = deviceId, enabled = enabled),
    ).source

    /** `POST /admin/sources/:id/sync` — sync the source now, with what each of its devices did with it. */
    suspend fun syncSource(sourceId: String): SourceSyncOutcome =
        accepted(SourceSyncOutcome()) { http.postEmpty("admin/sources/$sourceId/sync") }

    /** `PATCH /admin/sources/:id` — toggle enabled (pause/resume) and/or patch config. */
    suspend fun patchSource(
        sourceId: String,
        enabled: Boolean? = null,
        config: Map<String, JsonElement>? = null,
        deviceId: String? = null,
        multiDeviceMode: SourceMultiDeviceMode? = null,
    ): SourceRecord = http.patchJson<PatchSourceBody, SourceResponse>(
        "admin/sources/$sourceId",
        PatchSourceBody(
            enabled = enabled,
            config = config,
            deviceId = deviceId,
            multiDeviceMode = multiDeviceMode?.wireValue,
        ),
    ).source.also { source ->
        // Older gateways can ignore an unknown PATCH field while still returning HTTP 200.
        if (multiDeviceMode != null && source.multiDeviceMode != multiDeviceMode.wireValue) {
            throw SourceModeTransitionNotConfirmed(multiDeviceMode)
        }
    }

    /**
     * `GET /admin/sources/:id/settings` — every setting the source has, with its value, where
     * that value comes from and what changing it does. Only on a gateway that advertises the
     * `sourceSettings` capability.
     */
    suspend fun sourceSettings(sourceId: String): SourceSettingsView =
        http.getJson("admin/sources/$sourceId/settings")

    /**
     * `PATCH /admin/sources/:id/settings` — change the named settings of one scope (the shared
     * ones, or [SourceSettingsChange.deviceId]'s own). 409 `SETTINGS_CHANGED` when the stored
     * settings moved past the change's revision.
     */
    suspend fun patchSourceSettings(sourceId: String, change: SourceSettingsChange): SourceSettingsChangeResult =
        http.patchJson("admin/sources/$sourceId/settings", change)

    /** Replace the complete, expiring OS-permission snapshot for one phone-hosted source. */
    suspend fun putPermissionHealth(sourceId: String, snapshot: PermissionHealthSnapshot) {
        http.putJson<PermissionHealthSnapshot, OkResponse>(
            "admin/sources/$sourceId/permission-health",
            snapshot,
        )
    }

    /** Report whether this phone's OS settings can turn a carrier wake into a visible alert. */
    suspend fun reportPushHealth(deviceId: String, status: String) {
        http.postJson<JsonObject, OkResponse>(
            "admin/devices/$deviceId/push-health",
            buildJsonObject { put("status", status) },
        )
    }

    /** `DELETE /admin/sources/:id` — remove a source (gateway routes to the hosting collector). */
    suspend fun removeSource(sourceId: String) = http.delete("admin/sources/$sourceId")

    /**
     * `POST /admin/sources/:id/members` — join this device to a source another
     * device already hosts. Idempotent for a device that is already a member.
     */
    suspend fun joinSourceMember(sourceId: String, deviceId: String): SourceMembershipResponse =
        http.postJson<SourceMemberBody, SourceMembershipResponse>(
            "admin/sources/$sourceId/members",
            SourceMemberBody(deviceId = deviceId),
        )

    /**
     * `DELETE /admin/sources/:id/members/:deviceId` — detach one device from a
     * source; the other members keep hosting it. 409 `LAST_MEMBER` when the device
     * is the only host (pause the source instead), 409 `DEVICE_NOT_MEMBER` when it
     * never hosted it.
     */
    suspend fun detachSourceMember(sourceId: String, deviceId: String): SourceMembershipResponse =
        http.deleteJson("admin/sources/$sourceId/members/$deviceId")

    /**
     * `GET /admin/sources/:id/debug` — the collector-side debug snapshot (cursor/stats). The
     * gateway proxies this to the owning device, so the shape is source-defined; we return it
     * as pretty-printed JSON for the debug sheet rather than decoding per-source.
     */
    suspend fun sourceDebug(sourceId: String): String {
        val raw = http.getRaw("admin/sources/$sourceId/debug")
        return runCatching {
            DEBUG_PRETTY.encodeToString(JsonElement.serializer(), OmnesisJson.parseToJsonElement(raw))
        }.getOrDefault(raw)
    }

    /**
     * `POST /admin/sources/:id/resync` — read the whole source again in [mode]: in place
     * deletes nothing, from scratch deletes what the source indexed first. Only a gateway whose
     * source listing carries `resyncModes` reads the mode; an older one ignores it and deletes.
     */
    suspend fun resyncSource(sourceId: String, mode: ResyncMode): SourceResyncOutcome {
        // The gateway can change while a filter editor or confirmation sheet is open.
        val inventory = http.getPrivateJson<Page<SourceRecord>>(
            listOf("admin", "sources"),
            headers = mapOf("Cache-Control" to "no-cache, no-store"),
        )
        val source = inventory.items.singleOrNull { it.id == sourceId }
        if (mode.wire !in source?.resyncModes.orEmpty()) throw ResyncNotOffered()
        return accepted(SourceResyncOutcome(mode = mode.wire)) {
            http.postJsonSegments(listOf("admin", "sources", sourceId, "resync"), SourceResyncBody(mode.wire))
        }
    }

    /**
     * Send the requests of one resync, in order, stopping at the first that fails. Returns what
     * the last request that syncs answered.
     */
    suspend fun runResync(sourceId: String, steps: List<ResyncStep>): SourceActionAnswer? {
        var answer: SourceActionAnswer? = null
        steps.forEach { step ->
            when (step) {
                is ResyncStep.Resync -> answer = SourceActionAnswer.Resync(resyncSource(sourceId, step.mode))
                ResyncStep.DeleteAll -> deleteAllForSource(sourceId)
                ResyncStep.Sync -> answer = SourceActionAnswer.Sync(syncSource(sourceId))
            }
        }
        return answer
    }

    /** What an accepted action answered. One whose details this build cannot read was still accepted. */
    internal suspend fun <T> accepted(unread: T, call: suspend () -> T): T =
        try {
            call()
        } catch (_: GatewayException.Decoding) {
            unread
        }

    /**
     * `POST /documents/delete-all/source/:id` — delete all ingested documents (and analytics
     * rows) for a source. The first step of a resync from scratch on a gateway that predates
     * resync modes, followed by [syncSource]; newer gateways resync through [resyncSource].
     */
    suspend fun deleteAllForSource(sourceId: String): DeleteAllResponse =
        http.postEmpty("documents/delete-all/source/$sourceId")

    private companion object {
        val ROLE_SLUG = Regex("[a-z][a-z0-9-]*")
        val PROVIDER_SLUG = Regex("[a-z0-9][a-z0-9-]*")
        val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")
        /** Pretty-printer for the free-form debug payload (display only, never re-sent). */
        val DEBUG_PRETTY = Json(OmnesisJson) { prettyPrint = true }

        /**
         * Percent-encode one URL path segment (parity with the iOS client's
         * `percentEncode`). `URLEncoder` targets query strings (`+` for
         * space), so spaces come back as `%20`. Capability slugs are
         * `[a-z-]` in practice — this is belt-and-braces.
         */
        fun pathEncode(segment: String): String =
            java.net.URLEncoder.encode(segment, Charsets.UTF_8).replace("+", "%20")
    }
}

private fun PrivacySubscriptionApprovalDetail.requireTrustedSubscriptionApproval():
    PrivacySubscriptionApprovalDetail = apply {
        require(id.isNotBlank() && subscriptionId.isNotBlank() && workflowHandle.isNotBlank()) {
            "Subscription approval response is incomplete"
        }
        require(status in setOf("pending", "approved", "denied", "expired")) {
            "Subscription approval status is invalid"
        }
        require(revision > 0 && revisionId.isNotBlank() && createdAt > 0 && expiresAt > 0) {
            "Subscription approval revision metadata is incomplete"
        }
        require(integration.displayName.isNotBlank() && integration.source == "token") {
            "Subscription approval integration identity is incomplete"
        }
        require(
            interpretedCondition.summary.isNotBlank() &&
                interpretedCondition.pushDetail == "existence",
        ) {
            "Subscription approval interpretation is incomplete"
        }
        require(
            interpretation == interpretedCondition &&
                workflowId.isNotBlank() &&
                workflow.id == workflowId &&
                workflow.name.isNotBlank() &&
                workflow.purpose.isNotBlank(),
        ) {
            "Subscription approval workflow identity is incomplete"
        }
        require(hasExactlyOneTrustedOwner()) {
            "Subscription approval owner is invalid"
        }
        require(condition.kind == "natural-language" && condition.description.isNotBlank()) {
            "Subscription approval condition is incomplete"
        }
        require(reaction.kind == "agent-workflow" && reaction.instruction.isNotBlank()) {
            "Subscription approval reaction is incomplete"
        }
        require(
            categories.all { it.isNotBlank() } &&
                policyRevision.isNotBlank(),
        ) {
            "Subscription approval privacy metadata is incomplete"
        }
    }

/**
 * Exactly one owner: a paired agent device consistent with its id, or a
 * connected app (an MCP access grant) with no device at all.
 */
private fun PrivacySubscriptionApprovalDetail.hasExactlyOneTrustedOwner(): Boolean {
    val device = integrationDevice
    val deviceOwned = device != null &&
        !integrationDeviceId.isNullOrBlank() &&
        device.id == integrationDeviceId &&
        device.name.isNotBlank() &&
        device.kind == "agent" &&
        connection == null
    val owner = connection
    val connectionOwned = owner != null &&
        integrationDeviceId == null &&
        integrationDevice == null &&
        owner.grantId.isNotBlank() &&
        owner.name.isNotBlank()
    return deviceOwned || connectionOwned
}

/** The largest approval page the gateway serves. */
const val PRIVACY_APPROVALS_PAGE_MAX = 500

/** The agent logos a gateway's portal serves, which [AdminClient.agentLogo] may fetch. */
val AGENT_LOGO_FILES: Set<String> = setOf("claude.svg", "antigravity.svg", "openclaw.svg", "hermes.png")
