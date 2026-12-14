// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import android.text.format.DateFormat
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.Reply
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.MarkdownText
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.DocumentContinuationView
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** How long an item stays marked after the reader is taken to it. */
private const val HIGHLIGHT_MILLIS = 2_500L

/** How far a marked row's tint reaches past its text on each side. */
private val HighlightOutset = 8.dp

/**
 * A document body as the sequence its items describe, under the same header
 * the plain body has. Rows are laid out lazily and keyed by item id, so a day
 * of thousands of items scrolls like a day of ten.
 *
 * [header] is the document's header and quick facts. [focusItemId] is the item
 * to open at, marked until the reader has had time to see it.
 */
@Composable
internal fun ItemizedDocumentBody(
    itemized: ItemizedDocument,
    continuation: DocumentContinuationView?,
    focusItemId: String?,
    readOnly: Boolean,
    onOpenPerson: (String) -> Unit,
    onOpenDocument: (String) -> Unit,
    onOpenDocumentItem: (documentId: String, itemId: String) -> Unit,
    modifier: Modifier = Modifier,
    header: @Composable () -> Unit,
) {
    // Lazy rows ahead of the first segment: the header, the section title, and the part bar when there is one.
    val leading = if (continuation != null) 3 else 2
    val focusIndex = focusItemId?.let(itemized::indexOf)
    val listState = rememberLazyListState(initialFirstVisibleItemIndex = focusIndex?.let { it + leading } ?: 0)
    var marked by rememberSaveable(focusItemId) { mutableStateOf(focusItemId.takeIf { focusIndex != null }) }
    val frozen = LocalInspectionMode.current
    LaunchedEffect(marked) {
        if (marked != null && !frozen) {
            delay(HIGHLIGHT_MILLIS)
            marked = null
        }
    }
    val scope = rememberCoroutineScope()
    val formatTime = rememberItemTimeFormat()

    LazyColumn(
        modifier = modifier.fillMaxSize(),
        state = listState,
        contentPadding = PaddingValues(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        item(key = "header", contentType = "header") {
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) { header() }
        }
        partBar("part-bar-top", continuation, readOnly, onOpenDocument)
        item(key = "content-title", contentType = "title") { FlatSectionHeader(title = stringResource(R.string.document_content_title)) }
        itemsIndexed(
            items = itemized.segments,
            key = { _, segment -> segment.key },
            contentType = { _, segment -> if (segment is ItemSegment) "item" else "text" },
        ) { _, segment ->
            when (segment) {
                is OutsideSegment -> OutsideText(segment.text)
                is ItemSegment -> {
                    val reply = itemized.replyTarget(segment)
                    val onOpenReply: (() -> Unit)? = when (reply) {
                        is ReplyTarget.SameDocument -> fun() {
                            val index = itemized.indexOf(reply.item.id) ?: return
                            marked = reply.item.id
                            scope.launch { listState.animateScrollToItem(index + leading) }
                        }
                        is ReplyTarget.OtherDocument ->
                            if (readOnly) null else fun() { onOpenDocumentItem(reply.documentId, reply.itemId) }
                        is ReplyTarget.Unavailable, null -> null
                    }
                    ItemRow(
                        item = segment,
                        reply = reply,
                        marked = marked == segment.id,
                        formatTime = formatTime,
                        onOpenPerson = onOpenPerson.takeUnless { readOnly },
                        onOpenReply = onOpenReply,
                    )
                }
            }
        }
        partBar("part-bar-bottom", continuation, readOnly, onOpenDocument)
        item(key = "end", contentType = "end") { Spacer(Modifier.height(28.dp)) }
    }
}

private fun LazyListScope.partBar(
    key: String,
    continuation: DocumentContinuationView?,
    readOnly: Boolean,
    onOpenDocument: (String) -> Unit,
) {
    if (continuation == null) return
    item(key = key, contentType = "part-bar") { DocumentPartBar(continuation, readOnly, onOpenDocument) }
}

/** "Part 2 of 3" with the way to the part before and the part after. */
@Composable
internal fun DocumentPartBar(continuation: DocumentContinuationView, readOnly: Boolean, onOpenDocument: (String) -> Unit) {
    val c = OmTheme.colors
    val neighbours = continuation.neighbours()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(c.bgSecondary),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PartStep(
            target = neighbours.previous.takeUnless { readOnly },
            icon = { tint -> Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, stringResource(R.string.document_part_previous), tint = tint) },
            onOpenDocument = onOpenDocument,
        )
        Text(
            stringResource(R.string.document_part_of, continuation.part, continuation.parts),
            modifier = Modifier.weight(1f),
            textAlign = TextAlign.Center,
            fontSize = 13.sp,
            fontWeight = FontWeight.Medium,
            color = c.textSecondary,
        )
        PartStep(
            target = neighbours.next.takeUnless { readOnly },
            icon = { tint -> Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, stringResource(R.string.document_part_next), tint = tint) },
            onOpenDocument = onOpenDocument,
        )
    }
}

@Composable
private fun PartStep(target: String?, icon: @Composable (Color) -> Unit, onOpenDocument: (String) -> Unit) {
    val c = OmTheme.colors
    IconButton(onClick = { target?.let(onOpenDocument) }, enabled = target != null) {
        icon(if (target != null) c.accent else c.textMuted.copy(alpha = 0.4f))
    }
}

@Composable
private fun OutsideText(text: String) {
    SelectionContainer {
        MarkdownText(markdown = text, color = OmTheme.colors.textPrimary, style = TextStyle(fontSize = 14.sp))
    }
}

@Composable
private fun ItemRow(
    item: ItemSegment,
    reply: ReplyTarget?,
    marked: Boolean,
    formatTime: (Instant) -> String,
    onOpenPerson: ((String) -> Unit)?,
    onOpenReply: (() -> Unit)?,
) {
    val c = OmTheme.colors
    val tint by animateColorAsState(if (marked) c.accent.copy(alpha = 0.16f) else Color.Transparent, label = "item-mark")
    val row = Modifier
        .fillMaxWidth()
        .drawBehind {
            if (tint.alpha > 0f) {
                val outset = HighlightOutset.toPx()
                drawRoundRect(
                    color = tint,
                    topLeft = Offset(-outset, -outset / 2),
                    size = Size(size.width + outset * 2, size.height + outset),
                    cornerRadius = CornerRadius(outset),
                )
            }
        }
    val time = item.at?.let(formatTime)
    if (item.isSystem) {
        SystemRow(item, time, row)
        return
    }
    Column(row, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        ItemHeader(item, time, onOpenPerson)
        if (reply != null) ReplyLabel(reply, formatTime, onOpenReply)
        if (item.quotes.isNotEmpty()) {
            MarkdownText(markdown = item.quotes, color = c.textSecondary, style = TextStyle(fontSize = 13.sp))
        }
        if (item.details.isNotEmpty()) {
            // An item without words of its own is what its line says.
            if (item.words.isEmpty()) {
                SelectionContainer { Text(item.details, fontSize = 14.sp, color = c.textPrimary) }
            } else {
                Text(item.details, fontSize = 12.sp, color = c.textMuted)
            }
        }
        if (item.words.isNotEmpty()) {
            SelectionContainer {
                if (item.literalWords) {
                    Text(item.words, fontSize = 14.sp, color = c.textPrimary)
                } else {
                    MarkdownText(markdown = item.words, color = c.textPrimary, style = TextStyle(fontSize = 14.sp))
                }
            }
        }
        if (item.trailer.isNotEmpty()) Text(item.trailer, fontSize = 12.sp, color = c.textMuted)
    }
}

/** A line the platform wrote, not a person: someone joined, a call was missed. */
@Composable
private fun SystemRow(item: ItemSegment, time: String?, modifier: Modifier) {
    val c = OmTheme.colors
    val said = listOf(item.details, item.words, item.trailer).filter { it.isNotEmpty() }.joinToString(" ")
    val line = when {
        said.isEmpty() -> time.orEmpty()
        time == null -> said
        else -> stringResource(R.string.document_item_label_with_time, said, time)
    }
    Text(
        line,
        modifier = modifier,
        textAlign = TextAlign.Center,
        fontSize = 12.sp,
        fontStyle = FontStyle.Italic,
        color = c.textMuted,
    )
}

@Composable
private fun ItemHeader(item: ItemSegment, time: String?, onOpenPerson: ((String) -> Unit)?) {
    val c = OmTheme.colors
    val name = itemAuthorLabel(item)
    val personId = item.author?.personId
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (name != null) {
            val canOpen = personId != null && onOpenPerson != null
            val open = if (personId != null && onOpenPerson != null) {
                Modifier
                    .clip(RoundedCornerShape(4.dp))
                    .clickable(
                        onClickLabel = stringResource(R.string.document_item_open_person, name),
                        role = Role.Button,
                    ) { onOpenPerson(personId) }
            } else {
                Modifier
            }
            Text(
                name,
                modifier = Modifier.weight(1f, fill = false).then(open).padding(vertical = 2.dp),
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (canOpen) c.accent else c.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (item.isAutomated) {
            Text(
                stringResource(R.string.document_item_automated),
                modifier = Modifier
                    .clip(RoundedCornerShape(4.dp))
                    .background(c.bgTertiary)
                    .padding(horizontal = 5.dp, vertical = 1.dp),
                fontSize = 10.sp,
                color = c.textSecondary,
                maxLines = 1,
                softWrap = false,
            )
        }
        if (time != null) {
            Text(
                time,
                fontSize = 12.sp,
                color = c.textMuted,
                maxLines = 1,
                softWrap = false,
                style = TextStyle(fontFeatureSettings = "tnum"),
            )
        }
        if (item.isEdited) {
            Icon(Icons.Outlined.Edit, stringResource(R.string.document_item_edited), tint = c.textMuted, modifier = Modifier.size(12.dp))
        }
        if (item.mentionsSelf) {
            Icon(Icons.Outlined.AlternateEmail, stringResource(R.string.document_item_mentions_you), tint = c.accent, modifier = Modifier.size(13.dp))
        }
    }
}

/** The name a row shows for an item's author, or null when the item has none to show. */
@Composable
private fun itemAuthorLabel(item: ItemSegment): String? {
    val author = item.author ?: return null
    if (author.isSelf) return stringResource(R.string.document_item_you)
    return author.personName?.takeIf { it.isNotBlank() } ?: author.name?.takeIf { it.isNotBlank() }
}

@Composable
private fun ReplyLabel(reply: ReplyTarget, formatTime: (Instant) -> String, onOpen: (() -> Unit)?) {
    val c = OmTheme.colors
    val earlier = stringResource(R.string.document_item_reply_to_earlier)
    val what: String
    val time: String?
    val action: String?
    when (reply) {
        is ReplyTarget.SameDocument -> {
            what = itemAuthorLabel(reply.item)?.let { stringResource(R.string.document_item_reply_to, it) } ?: earlier
            time = reply.item.at?.let(formatTime)
            action = stringResource(R.string.document_item_reply_show)
        }
        is ReplyTarget.OtherDocument -> {
            what = reply.title?.let { stringResource(R.string.document_item_reply_to_document, it) } ?: earlier
            time = reply.at?.let(::documentDetailTime)
            action = stringResource(R.string.document_item_reply_open)
        }
        is ReplyTarget.Unavailable -> {
            what = earlier
            time = reply.at?.let(::documentDetailTime)
            action = null
        }
    }
    val label = if (time == null) what else stringResource(R.string.document_item_label_with_time, what, time)
    val color = if (onOpen != null) c.accent else c.textMuted
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(4.dp))
            .then(if (onOpen != null) Modifier.clickable(onClickLabel = action, role = Role.Button, onClick = onOpen) else Modifier)
            .padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(Icons.AutoMirrored.Outlined.Reply, contentDescription = null, tint = color, modifier = Modifier.size(12.dp))
        Text(label, fontSize = 12.sp, color = color, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** An item's time of day in the device's zone, on the clock the device is set to. */
@Composable
private fun rememberItemTimeFormat(): (Instant) -> String {
    val context = LocalContext.current
    val locale = context.resources.configuration.locales[0] ?: Locale.getDefault()
    val use24HourClock = DateFormat.is24HourFormat(context)
    return remember(locale, use24HourClock) {
        val formatter = itemTimeFormatter(locale, use24HourClock, ZoneId.systemDefault())
        return@remember { instant: Instant -> formatter.format(instant) }
    }
}

internal fun itemTimeFormatter(locale: Locale, use24HourClock: Boolean, zone: ZoneId): DateTimeFormatter =
    DateTimeFormatter.ofPattern(if (use24HourClock) "HH:mm" else "h:mm a", locale).withZone(zone)
