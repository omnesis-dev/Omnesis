// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.annotation.StringRes
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.components.OmnesisPill
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.PillColors
import dev.omnesis.android.ui.common.GatewayErrorView
import java.io.File
import kotlinx.coroutines.delay

/** Where the Debug screens can go. */
class DebugNav(
    val back: () -> Unit = {},
    val open: (route: String) -> Unit = {},
    val openDocument: (id: String) -> Unit = {},
    val openPerson: (id: String, name: String?) -> Unit = { _, _ -> },
    val openTask: (id: String) -> Unit = {},
    val openConversation: (id: String) -> Unit = {},
    val openSettings: () -> Unit = {},
)

/**
 * Calls [refresh] now and then every [intervalMs] while the screen is in front. Leaving the
 * screen, or the app, cancels the wait and any read still running.
 */
@Composable
internal fun PollWhileVisible(intervalMs: Long, key: Any? = Unit, refresh: suspend () -> Unit) {
    val owner = LocalLifecycleOwner.current
    val latest by rememberUpdatedState(refresh)
    LaunchedEffect(owner, intervalMs, key) {
        owner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                latest()
                delay(intervalMs)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DebugScaffold(
    title: String,
    onBack: () -> Unit,
    onRefresh: (() -> Unit)? = null,
    refreshing: Boolean = false,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable (PaddingValues) -> Unit,
) {
    val c = OmTheme.colors
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.access_action_back))
                    }
                },
                actions = {
                    actions()
                    if (onRefresh != null) {
                        IconButton(onClick = onRefresh, enabled = !refreshing) {
                            if (refreshing) OmSpinner(Modifier.size(20.dp))
                            else Icon(Icons.Outlined.Refresh, stringResource(R.string.debug_refresh))
                        }
                    }
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = c.bgPrimary),
            )
        },
        content = content,
    )
}

/**
 * A Debug screen over one value. [header] stays while the value loads or fails, so a filter can
 * always be changed; [content] draws the value, under a notice when it could not be refreshed.
 */
@Composable
internal fun <T : Any> DebugPage(
    title: String,
    load: DebugLoad<T>,
    what: String,
    nav: DebugNav,
    onRefresh: (() -> Unit)?,
    actions: @Composable RowScope.() -> Unit = {},
    header: LazyListScope.() -> Unit = {},
    content: LazyListScope.(T) -> Unit,
) {
    DebugScaffold(title, nav.back, onRefresh, refreshing = load.loading && load.value != null, actions = actions) { padding ->
        LazyColumn(
            Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(OmSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            header()
            loaded(load, what, nav, onRefresh ?: {}, content)
        }
    }
}

/** A Debug screen over a list read page by page. [shown] keeps the read rows that match what the reader filtered on. */
@Composable
internal fun <T : Any> DebugListPage(
    title: String,
    list: DebugList<T>,
    what: String,
    nav: DebugNav,
    onRefresh: () -> Unit,
    onMore: () -> Unit,
    key: (T) -> Any,
    header: LazyListScope.() -> Unit = {},
    shown: List<T> = list.items,
    @StringRes empty: Int = R.string.debug_nothing,
    row: @Composable (T) -> Unit,
) {
    DebugScaffold(title, nav.back, onRefresh, refreshing = list.first.loading && list.items.isNotEmpty()) { padding ->
        LazyColumn(
            Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(OmSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            header()
            paged(list, what, nav, key, onRefresh, onMore, shown, empty, row)
        }
    }
}

/** The rows of one [load]: its value, or why there is none. */
internal fun <T : Any> LazyListScope.loaded(
    load: DebugLoad<T>,
    what: String,
    nav: DebugNav,
    onRetry: () -> Unit,
    content: LazyListScope.(T) -> Unit,
) {
    val value = load.value
    when {
        value != null -> {
            if (load.stale) item { Notice(stringResource(R.string.debug_stale), OmTheme.colors.warning) }
            content(value)
        }
        load.unsupported -> item { UnsupportedNotice() }
        load.error != null && !load.loading -> item {
            Box(Modifier.fillParentMaxHeight(0.8f)) {
                GatewayErrorView(what, load.error, onRetry, nav.openSettings)
            }
        }
        else -> item { LoadingRows(style = LoadingStyle.Cards) }
    }
}

/** Reads a screen's value when it opens, unless it is already there from before the reader left. */
@Composable
internal fun LoadOnce(load: DebugLoad<*>, onLoad: () -> Unit) {
    LaunchedEffect(Unit) { if (load.value == null) onLoad() }
}

/** The pages of a [DebugPager], with the button that reads the next one. */
internal fun <T : Any> LazyListScope.paged(
    list: DebugList<T>,
    what: String,
    nav: DebugNav,
    key: (T) -> Any,
    onRetry: () -> Unit,
    onMore: () -> Unit,
    shown: List<T> = list.items,
    @StringRes empty: Int = R.string.debug_nothing,
    row: @Composable (T) -> Unit,
) {
    loaded(list.first, what, nav, onRetry) {
        if (shown.isEmpty()) item { EmptyNote(stringResource(empty)) }
        items(shown.size, key = { key(shown[it]) }) { row(shown[it]) }
        if (list.nextCursor != null) item { LoadMoreButton(list.loadingMore, list.moreError, onMore) }
    }
}

@Composable
internal fun LoadMoreButton(loading: Boolean, failed: Boolean, onMore: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        if (failed) Notice(stringResource(R.string.debug_stale), OmTheme.colors.warning)
        OutlinedButton(onClick = onMore, enabled = !loading, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.debug_load_more))
        }
    }
}

@Composable
internal fun UnsupportedNotice() {
    OmnesisCard(Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
        Text(stringResource(R.string.debug_unsupported_title), style = MaterialTheme.typography.titleMedium, color = OmTheme.colors.textPrimary)
        Text(
            stringResource(R.string.debug_unsupported_body),
            style = MaterialTheme.typography.bodyMedium,
            color = OmTheme.colors.textSecondary,
            modifier = Modifier.padding(top = OmSpacing.xs),
        )
    }
}

@Composable
internal fun Notice(text: String, color: Color = OmTheme.colors.textSecondary) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = color,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(color.copy(alpha = 0.10f))
            .padding(OmSpacing.md),
    )
}

@Composable
internal fun EmptyNote(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.bodyMedium,
        color = OmTheme.colors.textSecondary,
        modifier = Modifier.fillMaxWidth().padding(vertical = OmSpacing.lg),
    )
}

@Composable
internal fun SectionTitle(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.SemiBold,
        color = OmTheme.colors.textPrimary,
        modifier = Modifier.padding(top = OmSpacing.sm).semantics { heading() },
    )
}

/** A card, tappable when [onClick] is set. */
@Composable
internal fun DebugCard(modifier: Modifier = Modifier, onClick: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    val base = modifier.fillMaxWidth()
    OmnesisCard(if (onClick != null) base.clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick) else base, padding = OmSpacing.lg) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm), content = content)
    }
}

/** A card's first line: what it is about, and a short state at the end. */
@Composable
internal fun CardTitle(text: String, chevron: Boolean = false, trailing: @Composable (() -> Unit)? = null) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Text(
            text,
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = FontWeight.Medium,
            color = OmTheme.colors.textPrimary,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        trailing?.invoke()
        if (chevron) Chevron()
    }
}

@Composable
internal fun Chevron(icon: ImageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight) {
    Icon(icon, contentDescription = null, tint = OmTheme.colors.textMuted, modifier = Modifier.size(20.dp))
}

/** A row that opens another screen. */
@Composable
internal fun Link(text: String, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.bodyLarge, color = OmTheme.colors.textPrimary, modifier = Modifier.weight(1f))
        Chevron()
    }
}

@Composable
internal fun Secondary(text: String, maxLines: Int = Int.MAX_VALUE, color: Color = OmTheme.colors.textSecondary) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = color, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
}

@Composable
internal fun Body(text: String) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textPrimary)
}

/** A text button whose words line up with the text around it. */
@Composable
internal fun InlineButton(text: String, enabled: Boolean = true, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = enabled, contentPadding = PaddingValues(end = OmSpacing.lg)) { Text(text) }
}

/** A label and its value on one line; a long value wraps beside its label. */
@Composable
internal fun Fact(label: String, value: String, color: Color = OmTheme.colors.textPrimary, onClick: (() -> Unit)? = null) {
    Row(
        Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(onClick = onClick).heightIn(min = 48.dp) else Modifier),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.lg),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary, modifier = Modifier.weight(0.45f))
        Text(
            value,
            style = MaterialTheme.typography.bodySmall,
            color = if (onClick != null) OmTheme.colors.accent else color,
            textAlign = TextAlign.End,
            modifier = Modifier.weight(0.55f),
        )
    }
}

/** Two figures or more side by side, each over its label. */
@Composable
internal fun Figures(vararg figures: Pair<String, String>, warn: Set<Int> = emptySet()) {
    val c = OmTheme.colors
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        figures.forEachIndexed { index, (label, value) ->
            Column(Modifier.weight(1f)) {
                Text(
                    value,
                    style = MaterialTheme.typography.titleMedium,
                    color = if (index in warn) c.danger else c.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(label, style = MaterialTheme.typography.labelMedium, color = c.textSecondary)
            }
        }
    }
}

enum class Tone { Good, Bad, Warn, Active, Neutral }

@Composable
internal fun TonePill(text: String, tone: Tone) {
    val c = OmTheme.colors
    val color = when (tone) {
        Tone.Good -> c.success
        Tone.Bad -> c.danger
        Tone.Warn -> c.warning
        Tone.Active -> c.accent
        Tone.Neutral -> return OmnesisPill(text, PillColors(c.bgTertiary, c.textSecondary))
    }
    OmnesisPill(text, PillColors(color.copy(alpha = 0.15f), color))
}

/** One choice out of several, on a line that scrolls sideways when they do not fit. */
@Composable
internal fun <T> Choices(options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        options.forEach { (value, label) ->
            FilterChip(selected = value == selected, onClick = { onSelect(value) }, label = { Text(label) })
        }
    }
}

/** A field that narrows the list under it as the reader types. */
@Composable
internal fun FilterField(label: String, text: String, onText: (String) -> Unit) {
    OutlinedTextField(text, onText, label = { Text(label) }, singleLine = true, modifier = Modifier.fillMaxWidth())
}

/** A row that opens to show more. */
@Composable
internal fun Disclosure(title: String, initiallyOpen: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    var open by rememberSaveable { mutableStateOf(initiallyOpen) }
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().clickable { open = !open }.heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.accent, modifier = Modifier.weight(1f))
            Chevron(if (open) Icons.Outlined.KeyboardArrowUp else Icons.Outlined.KeyboardArrowDown)
        }
        if (open) Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm), content = content)
    }
}

/** Text shown exactly as it is: a query, JSON, a prompt. It wraps and can be selected. */
@Composable
internal fun CodeBlock(text: String) {
    SelectionContainer {
        Text(
            text,
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            color = OmTheme.colors.textPrimary,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(8.dp))
                .background(OmTheme.colors.bgTertiary)
                .padding(OmSpacing.md),
        )
    }
}

/** Bars for a short series, scaled to its largest value. */
@Composable
internal fun Bars(values: List<Double>, modifier: Modifier = Modifier) {
    val color = OmTheme.colors.accent
    val track = OmTheme.colors.bgTertiary
    val top = values.maxOrNull()?.takeIf { it > 0 } ?: 1.0
    Canvas(modifier.fillMaxWidth().heightIn(min = 40.dp)) {
        if (values.isEmpty()) return@Canvas
        val slot = size.width / values.size
        val gap = (slot * 0.2f).coerceAtMost(4.dp.toPx())
        values.forEachIndexed { index, value ->
            val height = (size.height * (value / top)).toFloat().coerceAtLeast(1.dp.toPx())
            drawRect(
                if (value > 0) color else track,
                topLeft = Offset(index * slot, size.height - height),
                size = Size((slot - gap).coerceAtLeast(1f), height),
            )
        }
    }
}

/** Opens the share sheet with a file holding [text], named [fileName]. */
@Composable
internal fun rememberFileSharer(): (fileName: String, mimeType: String, text: String) -> Unit {
    val context = LocalContext.current
    return { fileName, mimeType, text ->
        val send = Intent(Intent.ACTION_SEND)
            .setType(mimeType)
            .putExtra(Intent.EXTRA_STREAM, exportFile(context, fileName, text))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(Intent.createChooser(send, null))
    }
}

/**
 * Writes [text] to a file another app can be given, because a result can be larger than an intent may
 * carry. One export is kept at a time, in a folder of its own: other screens share files from the one above.
 */
internal fun exportFile(context: Context, fileName: String, text: String): Uri {
    val directory = File(context.cacheDir, "shared/debug-exports").apply { deleteRecursively(); mkdirs() }
    val file = File(directory, fileName).apply { writeText(text) }
    return FileProvider.getUriForFile(context, "${context.packageName}.shared", file)
}
