// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.AndroidEntryPoint
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.ui.settings.AppLocaleManager
import dev.omnesis.android.ui.settings.AppearanceMode
import dev.omnesis.android.ui.settings.AppearanceStore
import java.io.File
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** One foreground review per invocation. No share intent can trigger a save by itself. */
@AndroidEntryPoint
class ShareActivity : ComponentActivity() {
    private val vm: ShareViewModel by viewModels()
    private val screenshot = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let(vm::attachScreenshot)
    }
    @Inject lateinit var appearance: AppearanceStore

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AppLocaleManager.wrapBaseContext(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        window.decorView.filterTouchesWhenObscured = true
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        vm.accept(intent, restored = savedInstanceState != null)
        setContent {
            val state by vm.state.collectAsStateWithLifecycle()
            val theme by appearance.mode.collectAsStateWithLifecycle()
            val dark = when (theme) {
                AppearanceMode.LIGHT -> false
                AppearanceMode.DARK -> true
                AppearanceMode.SYSTEM -> isSystemInDarkTheme()
            }
            BackHandler(enabled = state.saving) {}
            LaunchedEffect(state.saved) {
                if (state.saved) {
                    Toast.makeText(this@ShareActivity, R.string.share_saved, Toast.LENGTH_LONG).show()
                    finish()
                }
            }
            OmnesisTheme(darkTheme = dark) {
                ShareComposer(state, onCancel = { finish() }, onEdit = vm::edit, onSave = vm::save,
                    onAttach = { screenshot.launch(shareImages.toTypedArray()) })
            }
        }
    }
}

internal fun ShareItem.Attachment.isAudio() = mimeType.startsWith("audio/")

internal data class RecentShare(val id: String, val timestamp: String)

internal data class ShareDraft(
    val gateway: String = "",
    val loading: Boolean = true,
    val items: List<DraftItem> = emptyList(),
    val skipped: Int = 0,
    val note: String = "",
    val options: ShareOptions = ShareOptions(),
    val recent: RecentShare? = null,
    val append: Boolean = false,
    val saving: Boolean = false,
    val saved: Boolean = false,
    val error: Int? = null,
) {
    val valid: Boolean get() = !loading && !saving && !saved && items.size in 1..MAX_ITEMS &&
        note.length <= 8192 && items.sumOf { it.size } <= MAX_BYTES && items.none {
            if (it.contacts.isNotEmpty() && it.contacts.none { field -> field.selected }) return@none true
            if (it.offset.isNotBlank() && offsetSeconds(it.offset) == null) return@none true
            if (it.payload is ShareItem.Quote && it.payload.text.isBlank()) return@none true
            val file = it.payload as? ShareItem.Attachment
            file != null && file.isAudio() && !file.keepOriginal && !file.transcribe
        }

    val needsConfirmation: Boolean get() =
        items.any { it.payload is ShareItem.Link && it.payload.enrich != LinkDepth.OFF } &&
            (!options.disclosed || options.mode == LinkMode.ASK)

    fun replace(index: Int, item: DraftItem) = copy(items = items.toMutableList().apply { set(index, item) })
    fun remove(index: Int) = copy(items = items.toMutableList().apply { removeAt(index) })
    fun moveUp(index: Int) = copy(items = items.toMutableList().apply { add(index - 1, removeAt(index)) })

    fun withoutEnrichment() = items.map {
        val url = it.payload as? ShareItem.Link
        if (url == null) it else it.copy(payload = url.copy(enrich = LinkDepth.OFF))
    }
}

@HiltViewModel
internal class ShareViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val shares: SharedNotes,
    private val preferences: SharePreferences,
) : ViewModel() {
    private val mutable = MutableStateFlow(ShareDraft())
    val state = mutable.asStateFlow()
    private var started = false
    private var owner: String? = null
    private var folder: File? = null
    private var lastOperation: Job? = null

    fun accept(intent: Intent, restored: Boolean) {
        if (started) return // Retained across rotation.
        started = true
        val target = shares.destination()
        // A new VM receiving a saved activity cannot prove that the original pairing is still current.
        if (restored || target == null || !target.admin) {
            mutable.value = ShareDraft(loading = false, error = if (restored) R.string.share_moved else R.string.share_admin)
            return
        }
        owner = target.key
        val options = preferences.settings.value
        lastOperation = viewModelScope.launch {
            try {
                val dir = shares.outbox.newDraft()
                folder = dir
                val result = withContext(Dispatchers.IO) { importShare(context, intent, dir, options.initial) }
                val items = result.items.map {
                    val link = it.payload as? ShareItem.Link
                    if (link != null && link.host() in options.excluded) it.copy(payload = link.copy(enrich = LinkDepth.OFF)) else it
                }
                mutable.value = ShareDraft(target.label, false, items, result.skipped, recent = preferences.recent(target.key),
                    options = options, error = if (result.items.isEmpty()) R.string.share_empty else null)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { mutable.value = ShareDraft(loading = false, error = R.string.share_empty) }
        }
    }

    fun edit(draft: ShareDraft) {
        if (!state.value.saving && !state.value.saved) mutable.value = draft.copy(error = null)
    }

    /** The picker grants temporary read access. Import now and discard the URI. */
    fun attachScreenshot(uri: Uri) {
        val draft = state.value
        val dir = folder ?: return
        if (draft.loading || draft.saving || draft.saved || draft.items.size >= MAX_ITEMS || owner != shares.destination()?.key) return
        mutable.value = draft.copy(saving = true)
        lastOperation = viewModelScope.launch {
            try {
                require(uri.scheme == "content")
                val send = Intent(Intent.ACTION_SEND).setType("image/*").putExtra(Intent.EXTRA_STREAM, uri)
                val image = withContext(Dispatchers.IO) {
                    importShare(context, send, dir, LinkDepth.OFF, MAX_BYTES - draft.items.sumOf { it.size }).items.single()
                }
                require((image.payload as? ShareItem.Attachment)?.mimeType?.startsWith("image/") == true)
                mutable.value = draft.copy(items = draft.items + image, error = null)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { mutable.value = draft.copy(error = R.string.share_picker_error) }
        }
    }

    fun save(enrich: Boolean) {
        val draft = state.value
        if (!draft.valid) return
        val key = owner ?: return
        val dir = folder ?: return
        if (key != shares.destination()?.key) {
            mutable.value = draft.copy(error = R.string.share_moved)
            return
        }
        mutable.value = draft.copy(saving = true)
        lastOperation = viewModelScope.launch {
            try {
                val upload = withContext(Dispatchers.IO) {
                    (if (enrich) draft.items else draft.withoutEnrichment()).map(::preparePrivateCopy)
                }
                shares.outbox.save(dir, key, upload, draft.note,
                    appendTo = draft.recent?.id?.takeIf { draft.append })
                val deltas = draft.options.excluded - preferences.settings.value.excluded
                if (deltas.isNotEmpty()) {
                    val current = preferences.settings.value
                    preferences.set(current.copy(excluded = current.excluded + deltas))
                }
                if (draft.needsConfirmation) {
                    val current = preferences.settings.value
                    preferences.set(current.copy(disclosed = true,
                        mode = if (!enrich && !current.disclosed) LinkMode.NEVER else current.mode))
                }
                mutable.value = draft.copy(saved = true)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { mutable.value = draft.copy(error = R.string.share_error) }
        }
    }

    override fun onCleared() {
        val dir = folder ?: return
        val operation = lastOperation
        viewModelScope.launch(Dispatchers.IO + NonCancellable) {
            operation?.join()
            dir.deleteRecursively()
        }
    }
}
