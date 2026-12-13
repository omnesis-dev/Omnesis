// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import dev.omnesis.android.transport.dto.*
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/**
 * What the session has learnt about an entry from the choices and previews it read: its full name and its depth in its
 * tree, and whether the latest preview found it [missing] from the account's list, with the gateway's [reason].
 */
internal data class FilterEntryHint(val label: String?, val depth: Int? = null, val missing: Boolean = false, val reason: String? = null)

/**
 * One editing session's view of the gateway: at most two requests in flight, and what the responses taught about
 * each account (its fields) and each entry (its name and depth), so every screen of the session names and captions
 * entries alike. Hints are presentation only; counts and states always come from a fresh response.
 */
internal class FilterEditorSession(private val delegate: FilterEditorGateway) : FilterEditorGateway {
    override val currentPairing get() = delegate.currentPairing
    override fun isCurrent() = delegate.isCurrent()
    override suspend fun document(id: String): DocumentDetail = admitted { delegate.document(id) }.also {
        check(isCurrent() && it.id == id) { "Gateway pairing or document changed. Reopen this filter." }
    }
    private val admission = Semaphore(2)
    private val mutableHints = MutableStateFlow<Map<Pair<String, String>, FilterEntryHint>>(emptyMap())
    private val mutableEditors = MutableStateFlow<Map<String, FilterEditor>>(emptyMap())
    val hints = mutableHints.asStateFlow()
    /** The latest editor response of each account this session read. */
    val editors = mutableEditors.asStateFlow()
    fun label(sourceId: String, ref: FilterRef): String? = hints.value[sourceId to filterRefKey(ref)]?.label ?: ref.label
    private fun remember(sourceId: String, values: List<Pair<FilterRef, FilterEntryHint>>) {
        mutableHints.update { previous ->
            previous + values.associate { (ref, hint) ->
                val key = sourceId to filterRefKey(ref)
                key to hint.copy(label = hint.label ?: previous[key]?.label, depth = hint.depth ?: previous[key]?.depth)
            }
        }
    }
    private suspend fun <T> admitted(call: suspend () -> T): T = admission.withPermit { withContext(NonCancellable) { call() } }

    override suspend fun editor(sourceId: String): FilterEditor = admitted { delegate.editor(sourceId) }.also { result ->
        check(result.sourceId == sourceId) { "The filter belongs to another source. Reopen this filter." }
        mutableEditors.update { it + (sourceId to result) }
    }
    override suspend fun preview(policy: SourceFilter): FilterPreview = admitted { delegate.preview(policy) }.also { result ->
        check(result.pending || result.sourceId == policy.sourceId) { "The preview belongs to another source. Reopen this filter." }
        // A missing entry's label is its id: it is remembered as missing, keeping any name read for it before.
        remember(policy.sourceId, result.items.map { item ->
            item.ref to if (item.missing == true) FilterEntryHint(null, item.depth, missing = true, reason = item.reason) else FilterEntryHint(item.label, item.depth)
        })
    }
    override suspend fun options(sourceId: String, field: String, query: String, parentId: String?, device: String?, cursor: String?): FilterOptions =
        admitted { delegate.options(sourceId, field, query, parentId, device, cursor) }.also { result ->
            check(result.sourceId == sourceId) { "The choices belong to another source. Reopen this filter." }
            remember(sourceId, result.items.flatMap { option -> option.selectionRefs.map { it to FilterEntryHint(option.label, option.depth) } })
        }
    override suspend fun unchecked(policy: SourceFilter, after: String?): FilterUncheckedRecords = admitted { delegate.unchecked(policy, after) }.also {
        check(it.sourceId == policy.sourceId) { "The records belong to another source. Reopen this filter." }
    }
    override suspend fun identifier(type: String, value: String): FilterIdentifierCheck = admitted { delegate.identifier(type, value) }
    override suspend fun resync(sourceId: String) = admitted { delegate.resync(sourceId) }
}

/** This gateway behind one session, so every screen of an editor shares the hints and the admission it holds. */
internal fun FilterEditorGateway.editorSession(): FilterEditorSession = this as? FilterEditorSession ?: FilterEditorSession(this)
