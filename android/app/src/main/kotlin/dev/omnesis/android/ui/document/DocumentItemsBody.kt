// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import android.text.format.DateFormat
import androidx.annotation.StringRes
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.material.icons.outlined.Mic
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
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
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
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** How long an item stays marked after the reader is taken to it. */
private const val HIGHLIGHT_MILLIS = 2_500L

/** How far a marked row's tint and outline reach past its text on each side. */
private val HighlightOutset = 8.dp

/** The outline that marks a row for a reader who cannot tell the tint apart. */
private val HighlightOutline = 1.5.dp

/**
 * A document body as the sequence its items describe, under the same header
 * the plain body has. Rows are laid out lazily and keyed by item id, so a day
 * of thousands of items scrolls like a day of ten.
 *
 * [header] is the document's header and quick facts. [itemNoun] is the
 * source's word for one item, when the gateway names one. [focusItemId] is
 * the item to open at: the list starts there, the row is tinted and outlined
 * until the reader has had time to see it, and focus moves to it so a screen
 * reader announces it.
 */
@Composable
internal fun ItemizedDocumentBody(
    itemized: ItemizedDocument,
    itemNoun: String?,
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
    val opened = focusItemId.takeIf { focusIndex != null }
    var marked by rememberSaveable(focusItemId) { mutableStateOf(opened) }
    // The row focus was last sent to keeps its focus target, so focus stays put once the mark fades.
    var focusTarget by rememberSaveable(focusItemId) { mutableStateOf(opened) }
    var focusPending by rememberSaveable(focusItemId) { mutableStateOf(opened) }
    val focusRequester = remember { FocusRequester() }
    val frozen = LocalInspectionMode.current
    LaunchedEffect(marked) {
        if (marked != null && !frozen) {
            delay(HIGHLIGHT_MILLIS)
            marked = null
        }
    }
    val listState = rememberLazyListState(initialFirstVisibleItemIndex = focusIndex?.let { it + leading } ?: 0)
    LaunchedEffect(focusPending) {
        val pending = focusPending ?: return@LaunchedEffect
        // Focus can only go to a row that is laid out.
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.any { it.key == "item:$pending" } }.first { it }
        withFrameNanos { }
        runCatching { focusRequester.requestFocus() }
        focusPending = null
    }
    val scope = rememberCoroutineScope()
    val formatTime = rememberItemTimeFormat(itemized)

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
                            focusTarget = reply.item.id
                            focusPending = reply.item.id
                            // A row the reader can already see whole stays where it is.
                            val layout = listState.layoutInfo
                            val shown = layout.visibleItemsInfo.firstOrNull { it.key == reply.item.key }
                            val inView = shown != null && shown.offset >= 0 && shown.offset + shown.size <= layout.viewportEndOffset
                            if (!inView) scope.launch { listState.animateScrollToItem(index + leading) }
                        }
                        is ReplyTarget.OtherDocument ->
                            if (readOnly) null else fun() { onOpenDocumentItem(reply.documentId, reply.itemId) }
                        is ReplyTarget.Unavailable, null -> null
                    }
                    ItemRow(
                        item = segment,
                        reply = reply,
                        itemNoun = itemNoun,
                        marked = marked == segment.id,
                        focusRequester = focusRequester.takeIf { focusTarget == segment.id },
                        time = formatTime(segment),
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
    itemNoun: String?,
    marked: Boolean,
    focusRequester: FocusRequester?,
    time: String?,
    onOpenPerson: ((String) -> Unit)?,
    onOpenReply: (() -> Unit)?,
) {
    val c = OmTheme.colors
    val tint by animateColorAsState(if (marked) c.accent.copy(alpha = 0.16f) else Color.Transparent, label = "item-mark")
    val outline by animateColorAsState(if (marked) c.accent else Color.Transparent, label = "item-mark-outline")
    val name = itemAuthorLabel(item)
    val voiceNote = stringResource(R.string.document_item_voice_note).takeIf { item.hasByline && item.isTranscribed }
    val spoken = listOfNotNull(name.takeIf { item.hasByline }, time, voiceNote, item.words.ifEmpty { item.block }).joinToString(", ")
    val row = Modifier
        .fillMaxWidth()
        .drawBehind {
            if (tint.alpha > 0f || outline.alpha > 0f) {
                val outset = HighlightOutset.toPx()
                val topLeft = Offset(-outset, -outset / 2)
                val extent = Size(size.width + outset * 2, size.height + outset)
                drawRoundRect(color = tint, topLeft = topLeft, size = extent, cornerRadius = CornerRadius(outset))
                drawRoundRect(
                    color = outline, topLeft = topLeft, size = extent, cornerRadius = CornerRadius(outset),
                    style = Stroke(HighlightOutline.toPx()),
                )
            }
        }
        .then(if (focusRequester != null) Modifier.focusRequester(focusRequester).focusable() else Modifier)
        .semantics(mergeDescendants = true) { contentDescription = spoken }
    if (!item.hasByline) {
        BlockRow(item, time, row)
        return
    }
    Column(row, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        ItemHeader(item, name, time, onOpenPerson)
        if (reply != null) ReplyLabel(reply, itemNoun, onOpenReply)
        SelectionContainer {
            if (item.literalWords) {
                Text(item.words, fontSize = 14.sp, color = c.textPrimary)
            } else {
                MarkdownText(
                    markdown = item.words, color = c.textPrimary, style = TextStyle(fontSize = 14.sp),
                    inlineStart = item.wordsStartInline,
                )
            }
        }
        if (item.trail.isNotEmpty()) MarkdownText(markdown = item.trail, color = c.textMuted, style = TextStyle(fontSize = 12.sp))
    }
}

/**
 * An item without an author, or one without words of its own: a line the
 * platform wrote, a message that is only an attachment, a call. The row is
 * the whole of what the source wrote for it, beside the time.
 */
@Composable
private fun BlockRow(item: ItemSegment, time: String?, modifier: Modifier) {
    val c = OmTheme.colors
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Box(Modifier.weight(1f, fill = false)) {
            SelectionContainer {
                MarkdownText(markdown = item.block, color = c.textMuted, style = TextStyle(fontSize = 13.sp))
            }
        }
        if (time != null) ItemTime(time)
    }
}

@Composable
private fun ItemTime(time: String) {
    Text(
        time,
        fontSize = 12.sp,
        color = OmTheme.colors.textMuted,
        maxLines = 1,
        softWrap = false,
        style = TextStyle(fontFeatureSettings = "tnum"),
    )
}

@Composable
private fun ItemHeader(item: ItemSegment, name: String?, time: String?, onOpenPerson: ((String) -> Unit)?) {
    val c = OmTheme.colors
    val personId = item.author?.personId
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (name != null) {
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
                color = if (personId != null && onOpenPerson != null) c.accent else c.textPrimary,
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
        if (time != null) ItemTime(time)
        if (item.isTranscribed) {
            Icon(Icons.Outlined.Mic, stringResource(R.string.document_item_voice_note), tint = c.textMuted, modifier = Modifier.size(13.dp))
        }
        // A source that writes its own edit marker after the words has already said so.
        if (item.isEdited && item.trail.isEmpty()) {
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

/**
 * What an item answers, in the row's own words: who wrote it, or that it is
 * an earlier item, with the start of what it says when it is in this
 * document and the name of its document when it is in another.
 */
@Composable
private fun ReplyLabel(reply: ReplyTarget, itemNoun: String?, onOpen: (() -> Unit)?) {
    val c = OmTheme.colors
    val what: String
    val excerpt: String?
    val action: String?
    when (reply) {
        is ReplyTarget.SameDocument -> {
            val name = itemAuthorLabel(reply.item) ?: reply.authorName
            what = name?.let { stringResource(R.string.document_item_reply_to, it) } ?: replyToEarlier(itemNoun)
            excerpt = reply.item.excerpt().takeIf { it.isNotEmpty() }
            action = stringResource(R.string.document_item_reply_show)
        }
        is ReplyTarget.OtherDocument -> {
            val name = reply.authorName
            val title = reply.title
            what = when {
                name != null && title != null -> stringResource(R.string.document_item_reply_to_in_document, name, title)
                name != null -> stringResource(R.string.document_item_reply_to, name)
                title != null -> replyToEarlierIn(itemNoun, title)
                else -> replyToEarlier(itemNoun)
            }
            excerpt = null
            action = stringResource(R.string.document_item_reply_open)
        }
        ReplyTarget.Unavailable -> {
            what = stringResource(R.string.document_item_reply_unavailable, replyToEarlier(itemNoun))
            excerpt = null
            action = null
        }
    }
    val color = if (onOpen != null) c.accent else c.textMuted
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(4.dp))
            .then(if (onOpen != null) Modifier.clickable(onClickLabel = action, role = Role.Button, onClick = onOpen) else Modifier)
            .padding(vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(Icons.AutoMirrored.Outlined.Reply, contentDescription = null, tint = color, modifier = Modifier.padding(top = 2.dp).size(12.dp))
        Column {
            Text(what, fontSize = 12.sp, color = color, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (excerpt != null) Text(excerpt, fontSize = 12.sp, color = c.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/**
 * The two labels that name an item by the word its source has for one, in
 * the reader's language. The words are the vocabulary sources share, never a
 * source's name.
 */
private class ItemNounLabels(@StringRes val earlier: Int, @StringRes val earlierInDocument: Int)

/** For a gateway that names no word, and for a word this app has no sentences for. */
private val ENTRY_LABELS = ItemNounLabels(R.string.document_item_reply_to_earlier_entry, R.string.document_item_reply_to_earlier_in_document_entry)

private val ITEM_NOUN_LABELS = mapOf(
    "message" to ItemNounLabels(R.string.document_item_reply_to_earlier_message, R.string.document_item_reply_to_earlier_in_document_message),
    "call" to ItemNounLabels(R.string.document_item_reply_to_earlier_call, R.string.document_item_reply_to_earlier_in_document_call),
    "voicemail" to ItemNounLabels(R.string.document_item_reply_to_earlier_voicemail, R.string.document_item_reply_to_earlier_in_document_voicemail),
    "turn" to ItemNounLabels(R.string.document_item_reply_to_earlier_turn, R.string.document_item_reply_to_earlier_in_document_turn),
    "comment" to ItemNounLabels(R.string.document_item_reply_to_earlier_comment, R.string.document_item_reply_to_earlier_in_document_comment),
)

private fun itemNounLabels(itemNoun: String?): ItemNounLabels = ITEM_NOUN_LABELS[itemNoun] ?: ENTRY_LABELS

/** "In reply to an earlier message", in the source's word for one item. */
@Composable
private fun replyToEarlier(itemNoun: String?): String = stringResource(itemNounLabels(itemNoun).earlier)

/** "In reply to an earlier message in <title>", on the same terms. */
@Composable
private fun replyToEarlierIn(itemNoun: String?, title: String): String = stringResource(itemNounLabels(itemNoun).earlierInDocument, title)

/**
 * An item's time in the device's zone, on the clock the device is set to,
 * with its date where [ItemizedDocument.itemDates] says the row states one.
 * Null for an item whose time is unknown.
 */
@Composable
private fun rememberItemTimeFormat(itemized: ItemizedDocument): (ItemSegment) -> String? {
    val context = LocalContext.current
    val locale = context.resources.configuration.locales[0] ?: Locale.getDefault()
    val use24HourClock = DateFormat.is24HourFormat(context)
    val dateAndTime = stringResource(R.string.document_item_date_time)
    return remember(itemized, locale, use24HourClock, dateAndTime) {
        val zone = ZoneId.systemDefault()
        val dates = itemized.itemDates(zone)
        val time = itemTimeFormatter(locale, use24HourClock, zone)
        val date = itemDateFormatter(DateFormat.getBestDateTimePattern(locale, if (dates.withYear) "yMMMd" else "MMMd"), locale, zone)
        return@remember { item: ItemSegment ->
            item.at?.let { at ->
                if (item.id in dates.dated) String.format(locale, dateAndTime, date.format(at), time.format(at)) else time.format(at)
            }
        }
    }
}

internal fun itemTimeFormatter(locale: Locale, use24HourClock: Boolean, zone: ZoneId): DateTimeFormatter =
    DateTimeFormatter.ofPattern(if (use24HourClock) "HH:mm" else "h:mm a", locale).withZone(zone)

/** An item's day in [zone], written by [pattern], the device locale's own pattern for a short date. */
internal fun itemDateFormatter(pattern: String, locale: Locale, zone: ZoneId): DateTimeFormatter =
    DateTimeFormatter.ofPattern(pattern, locale).withZone(zone)
