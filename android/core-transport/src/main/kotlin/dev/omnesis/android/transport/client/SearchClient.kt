// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.Annotation
import dev.omnesis.android.transport.dto.AnnotationDependent
import dev.omnesis.android.transport.dto.AnnotationsResponse
import dev.omnesis.android.transport.dto.AttachmentsResponse
import dev.omnesis.android.transport.dto.CreateMergeRuleBody
import dev.omnesis.android.transport.dto.DevAnnotationBody
import dev.omnesis.android.transport.dto.DocumentAttachment
import dev.omnesis.android.transport.dto.DocumentDate
import dev.omnesis.android.transport.dto.DocumentDatesResponse
import dev.omnesis.android.transport.dto.DocumentDetail
import dev.omnesis.android.transport.dto.DocumentEventTrail
import dev.omnesis.android.transport.dto.DocumentNearDupes
import dev.omnesis.android.transport.dto.DocumentPeople
import dev.omnesis.android.transport.dto.DocumentPeopleBody
import dev.omnesis.android.transport.dto.DocumentPeopleResponse
import dev.omnesis.android.transport.dto.DocumentRefs
import dev.omnesis.android.transport.dto.DocumentSummariesBody
import dev.omnesis.android.transport.dto.DocumentSummariesResponse
import dev.omnesis.android.transport.dto.DocumentSummary
import dev.omnesis.android.transport.dto.MergeCandidate
import dev.omnesis.android.transport.dto.MergeCandidatesResponse
import dev.omnesis.android.transport.dto.MergeClusterBody
import dev.omnesis.android.transport.dto.MergeClusterResult
import dev.omnesis.android.transport.dto.MergeDecisionInspection
import dev.omnesis.android.transport.dto.MergeRule
import dev.omnesis.android.transport.dto.MergeRuleGroup
import dev.omnesis.android.transport.dto.MergeRulesResponse
import dev.omnesis.android.transport.dto.Page
import dev.omnesis.android.transport.dto.PeopleResponse
import dev.omnesis.android.transport.dto.PeopleStats
import dev.omnesis.android.transport.dto.PersonDetail
import dev.omnesis.android.transport.dto.PersonDocumentEntry
import dev.omnesis.android.transport.dto.PersonMention
import dev.omnesis.android.transport.dto.PersonSummary
import dev.omnesis.android.transport.dto.RecentItemsResponse
import dev.omnesis.android.transport.dto.SearchBody
import dev.omnesis.android.transport.dto.SearchResponse
import dev.omnesis.android.transport.dto.SearchReadiness
import dev.omnesis.android.transport.dto.SelfCandidate
import dev.omnesis.android.transport.dto.SelfCandidateResponse
import dev.omnesis.android.transport.dto.SelfChoiceBody
import dev.omnesis.android.transport.dto.SelfChoiceResult
import kotlinx.coroutines.CancellationException
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.delete
import dev.omnesis.android.transport.http.getJson
import dev.omnesis.android.transport.http.post
import dev.omnesis.android.transport.http.postJson
import dev.omnesis.android.transport.http.postJsonDiscarding
import dev.omnesis.android.transport.http.putJson
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

/**
 * The gateway refuses a whole search over a zone it cannot name, and a bare offset such
 * as "GMT+02:00" is one, so only place names and UTC are sent.
 */
private fun isNamedZone(zone: String): Boolean = '/' in zone || zone == "UTC" || zone == "GMT"

/** Search + document read surface. Mirrors the iOS `SearchClient`. */
class SearchClient(private val http: GatewayHttp) {
    private val graphCapability = SearchGraphCapability()

    private companion object {
        const val BULK_LIMIT = 100
        const val PEOPLE_BULK_LIMIT = 200
    }

    suspend fun search(
        text: String,
        limit: Int? = null,
        verbose: Boolean = false,
        graphContext: Boolean = false,
        imagesOnly: Boolean = false,
        timeZone: String? = deviceTimeZone(),
    ): SearchResponse {
        val available = graphContext && graphContextAvailable()
        return http.postJson(
            "search",
            SearchBody(
                text = text, limit = limit, verbose = verbose,
                imagesOnly = true.takeIf { imagesOnly }, includeGraphContext = true.takeIf { available },
                timeZone = timeZone?.takeIf(::isNamedZone),
            ),
        )
    }

    /**
     * Forget the kept graph-context capability so the next search asks the gateway
     * again. Called when the app re-reads `/status` or the device socket reconnects.
     */
    fun invalidateSearchCapabilities() = graphCapability.invalidate()

    private suspend fun graphContextAvailable(): Boolean {
        val (kept, generation) = graphCapability.read()
        if (kept != null) return kept
        return try {
            readiness().graphContextAvailable
                .also { graphCapability.store(it, generation) }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            // Readiness is advisory: an older or unavailable capability endpoint
            // must not prevent ordinary search from working.
            if (SearchGraphCapability.isConclusive(error)) graphCapability.store(false, generation)
            false
        }
    }

    /** `GET /search/readiness` — whether semantic search is up, as of now. */
    suspend fun readiness(): SearchReadiness = http.getJson("search/readiness")

    suspend fun document(id: String): DocumentDetail = http.getJson("documents/$id")

    suspend fun people(id: String): List<PersonMention> =
        http.getJson<PeopleResponse>("documents/$id/people").people

    /** `POST /documents/people-bulk` — documents with nobody on them may be left out. */
    suspend fun documentPeople(ids: List<String>): Map<String, DocumentPeople> =
        ids.chunked(PEOPLE_BULK_LIMIT).flatMap { batch ->
            http.postJson<DocumentPeopleBody, DocumentPeopleResponse>("documents/people-bulk", DocumentPeopleBody(batch)).docs.toList()
        }.toMap()

    /**
     * The small picture of each document in [ids], by document id (`POST /documents/bulk`,
     * which takes [BULK_LIMIT] ids a call). A document without one, or that this device may
     * not read, is left out. [withDescriptions] adds what a model wrote about it, which the
     * gateway sends only along with the documents' text.
     */
    suspend fun documentPictures(ids: Collection<String>, withDescriptions: Boolean = false): Map<String, DocumentSummary> =
        ids.distinct().chunked(BULK_LIMIT).flatMap { batch ->
            http.postJson<DocumentSummariesBody, DocumentSummariesResponse>("documents/bulk", DocumentSummariesBody(batch, summary = !withDescriptions))
                .docs.filterValues { it.preview != null || it.caption != null }.toList()
        }.toMap()

    suspend fun refs(id: String, limit: Int = 25): DocumentRefs = try {
        coroutineScope {
            val outbound = async { outboundRefs(id, limit) }
            val inbound = async { inboundRefs(id, limit) }
            val outboundPage = outbound.await()
            val inboundPage = inbound.await()
            DocumentRefs(
                outbound = outboundPage.items,
                inbound = inboundPage.items,
                outboundPageInfo = outboundPage.pageInfo,
                inboundPageInfo = inboundPage.pageInfo,
            )
        }
    } catch (_: GatewayException.NotFound) {
        // Compatibility with gateways predating the direction-specific pages.
        http.getJson("documents/$id/refs")
    }

    suspend fun outboundRefs(
        id: String,
        limit: Int = 25,
        cursor: String? = null,
    ): Page<dev.omnesis.android.transport.dto.OutboundRef> =
        http.getJson(
            "documents/$id/refs/outbound",
            buildMap {
                put("limit", limit.toString())
                cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
            },
        )

    suspend fun inboundRefs(
        id: String,
        limit: Int = 25,
        cursor: String? = null,
    ): Page<dev.omnesis.android.transport.dto.InboundRef> =
        http.getJson(
            "documents/$id/refs/inbound",
            buildMap {
                put("limit", limit.toString())
                cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
            },
        )

    suspend fun documentDates(id: String): List<DocumentDate> =
        http.getJson<DocumentDatesResponse>("documents/$id/dates").dates

    suspend fun attachments(id: String): List<DocumentAttachment> =
        http.getJson<AttachmentsResponse>("documents/$id/attachments").attachments

    /** `GET /documents/:id/near-dupes` — near-duplicate edges for the inspector "Similar" section. */
    suspend fun nearDupes(
        id: String,
        limit: Int = 20,
        cursor: String? = null,
    ): DocumentNearDupes = http.getJson(
        "documents/$id/near-dupes",
        buildMap {
            put("limit", limit.toString())
            cursor?.takeIf { it.isNotBlank() }?.let { put("after", it) }
        },
    )

    /** `GET /documents/:id/trail` — the event trail seeded from this document, for the Timeline tab. */
    suspend fun documentTrail(id: String): DocumentEventTrail = http.getJson("documents/$id/trail")

    /**
     * `GET /documents/:id/annotations` — the agent's durable LLM-derived observations grounded
     * on this document ("Enriched by Omnesis"). Experimental-gated server-side: 404s when
     * experimental mode is off, so callers gate the request and swallow the miss.
     */
    suspend fun documentAnnotations(
        id: String,
        limit: Int = 20,
        cursor: String? = null,
    ): AnnotationsResponse =
        http.getJson(
            "documents/$id/annotations",
            buildMap {
                put("limit", limit.toString())
                put("includeDependents", "0")
                cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
            },
        )

    suspend fun annotationDependents(
        store: String,
        annotationId: String,
        limit: Int = 25,
        cursor: String? = null,
    ): Page<AnnotationDependent> =
        http.getJson(
            "admin/cognition/annotations/$store/$annotationId/dependents",
            buildMap {
                put("limit", limit.toString())
                cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
            },
        )

    /**
     * `DELETE /documents/:id` — remove a single document from the corpus for
     * privacy. The gateway also deletes its extracted-attachment
     * children. By default it writes a durable tombstone so a re-sync /
     * re-capture can't bring the page back; with [keepCopy] only this copy goes
     * and the source may bring it back. Requires a write scope for the
     * document's source (a read-only token gets a 403).
     */
    suspend fun deleteDocument(id: String, keepCopy: Boolean = false) =
        http.delete("documents/$id", if (keepCopy) mapOf("tombstone" to "0") else emptyMap())

    /** A source's newest items. Files attached to a document come inside it, from a gateway that can nest them. */
    suspend fun recent(
        sourceId: String,
        limit: Int = 25,
        cursor: String? = null,
    ): RecentItemsResponse =
        http.getJson(
            "sources/$sourceId/recent",
            buildMap {
                put("limit", limit.toString())
                put("attachments", "nested")
                cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
            },
        )

    suspend fun peoplePage(
        query: String? = null,
        limit: Int = 50,
        cursor: String? = null,
    ): Page<PersonSummary> {
        val params = buildMap {
            query?.takeIf { it.isNotBlank() }?.let { put("q", it) }
            put("limit", limit.toString())
            cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
        }
        return http.getJson("people", params)
    }

    suspend fun people(query: String? = null, limit: Int = 50): List<PersonSummary> =
        peoplePage(query, limit).items

    /**
     * `GET /people/stats` — summary counts for the People list view, including
     * the pending merge-candidate and active merge-rule totals that label the
     * two merge-shortcut buttons.
     */
    suspend fun peopleStats(): PeopleStats = http.getJson("people/stats")

    suspend fun person(id: String): PersonDetail = http.getJson("people/$id")

    suspend fun personDocuments(id: String, limit: Int = 30, offset: Int = 0): List<PersonDocumentEntry> =
        http.getJson<Page<PersonDocumentEntry>>(
            "people/$id/documents",
            mapOf("limit" to limit.toString(), "cursor" to offset.toString()),
        ).items

    /**
     * `GET /people/:id/annotations` — the agent's durable LLM-derived observations about this
     * person (the self person's are the user's own "Profile"). Experimental-gated server-side:
     * 404s when experimental mode is off, so callers gate the request and swallow the miss.
     */
    suspend fun personAnnotations(
        id: String,
        limit: Int = 20,
        cursor: String? = null,
    ): AnnotationsResponse =
        http.getJson(
            "people/$id/annotations",
            buildMap {
                put("limit", limit.toString())
                put("includeDependents", "0")
                cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
            },
        )

    /**
     * `GET /people/merge-rules` — operator-visible merge rules, each a
     * directional "loser → winner" identity merge. `resolve`+`details`+
     * `preMerge` request the pre-merge identities each side originally
     * carried, with their aliases and source-icon strips (mirrors the
     * portal's merge-rules page).
     */
    suspend fun mergeRules(): List<MergeRule> =
        http.getJson<MergeRulesResponse>(
            "people/merge-rules",
            mapOf("active" to "1", "resolve" to "1", "details" to "1", "preMerge" to "1"),
        ).rules

    /** `GET /people/:id/merge-rules` — the active rules that touch this person, newest first. */
    suspend fun personMergeRules(id: String, limit: Int = 100, cursor: String? = null): MergeRulesResponse =
        http.getJson(
            "people/$id/merge-rules",
            buildMap {
                put("resolve", "1")
                put("limit", limit.toString())
                cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
            },
        )

    /**
     * `POST /people/merge-rules` — record that two aliases name one person. The
     * identities join in a later pass, so the merge shows some seconds after this
     * returns. Recording a rule that exists already changes nothing. Needs `admin` scope.
     */
    suspend fun createMergeRule(body: CreateMergeRuleBody) =
        http.postJsonDiscarding("people/merge-rules", body)

    /** `DELETE /people/merge-rules/:id` — drop one rule, or veto one the gateway detected itself. */
    suspend fun deleteMergeRule(id: String) = http.delete("people/merge-rules/$id")

    /** `DELETE /people/merge-rules/group/:groupId` — undo everything one cluster merge recorded. */
    suspend fun deleteMergeRuleGroup(groupId: String) = http.delete("people/merge-rules/group/$groupId")

    /** `GET /people/merge-judge/decisions/:id`. Gateways that keep no such record 404. */
    suspend fun mergeDecision(id: String): MergeDecisionInspection =
        http.getJson("people/merge-judge/decisions/$id")

    /** `GET /admin/self/candidate` — the address to offer as the owner's own, when nobody is yet. */
    suspend fun selfCandidate(): SelfCandidate? =
        http.getJson<SelfCandidateResponse>("admin/self/candidate").candidate

    /** `PUT /admin/self` — make the person known by [email] the owner. Older gateways 404. */
    suspend fun setSelf(email: String): SelfChoiceResult =
        http.putJson("admin/self", SelfChoiceBody(email))

    /** Whole-card page; the gateway never splits one surviving identity. */
    suspend fun mergeRuleGroups(
        limit: Int = 25,
        cursor: String? = null,
        query: String? = null,
        kind: String? = null,
    ): Page<MergeRuleGroup> =
        http.getJson(
            "people/merge-rule-groups",
            buildMap {
                put("limit", limit.toString())
                cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
                query?.takeIf { it.isNotBlank() }?.let { put("q", it) }
                kind?.takeIf { it.isNotBlank() }?.let { put("kind", it) }
            },
        )

    /**
     * `GET /people/merge-candidates` — probable-duplicate identities the
     * fuzzy detector surfaced for review. The gateway returns them already
     * cluster-contiguous, each carrying the resolved people on both sides, so
     * the cluster card is built client-side. `status` defaults to `pending`;
     * the high `limit` keeps a cluster from being truncated mid-card.
     */
    suspend fun mergeCandidates(
        status: String = "pending",
        clusterLimit: Int = 25,
        cursor: String? = null,
        query: String? = null,
    ): MergeCandidatesResponse =
        http.getJson(
            "people/merge-candidates",
            buildMap {
                put("status", status)
                put("clusterLimit", clusterLimit.toString())
                cursor?.takeIf { it.isNotBlank() }?.let { put("cursor", it) }
                query?.takeIf { it.isNotBlank() }?.let { put("q", it) }
            },
        )

    /**
     * `POST /people/merge-candidates/merge-cluster` — unify N people into one
     * identity (the portal's primary merge action; the gateway creates the
     * N-1 user merge rules and re-picks the canonical). Needs `admin` scope.
     */
    suspend fun mergeCluster(personIds: List<String>, reason: String? = null): MergeClusterResult =
        http.postJson("people/merge-candidates/merge-cluster", MergeClusterBody(personIds, reason))

    /**
     * `POST /people/merge-candidates/:id/deny` — dismiss a candidate so the
     * detector won't re-propose it. Idempotent. Needs `admin` scope. The
     * `{ candidate }` response is discarded.
     */
    suspend fun denyMergeCandidate(id: String) = http.post("people/merge-candidates/$id/deny")

    /**
     * File a developer annotation (`OMNESIS_DEV_MODE`) — the operator →
     * engineer data-quality feedback channel. The `/dev/annotations` route
     * 404s when the gateway isn't in developer mode; the shake-to-annotate
     * affordance is only offered when `GET /status` reports `developer`, so
     * this is reached only in developer mode. The context snapshot carries
     * the filing platform and app version/build so an engineer triaging with
     * `omnesis dev-annotations` can tell which binary produced the note.
     * Mirrors the iOS `SearchClient.createDevAnnotation`.
     */
    suspend fun createDevAnnotation(
        targetType: String,
        targetId: String?,
        note: String,
        contextLabel: String?,
        deepLink: String?,
        appVersion: String?,
        appBuild: String?,
    ) = http.postJsonDiscarding(
        "dev/annotations",
        DevAnnotationBody(
            targetType = targetType,
            targetId = targetId,
            note = note,
            context = buildMap {
                put("platform", "android")
                contextLabel?.takeIf { it.isNotBlank() }?.let { put("label", it) }
                appVersion?.takeIf { it.isNotBlank() }?.let { put("appVersion", it) }
                appBuild?.takeIf { it.isNotBlank() }?.let { put("appBuild", it) }
            },
            deepLink = deepLink?.takeIf { it.isNotBlank() },
        ),
    )
}
