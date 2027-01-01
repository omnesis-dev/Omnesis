// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import android.graphics.BitmapFactory
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.ImageSearch
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.FileTypeIcon
import dev.omnesis.android.designsystem.components.MiddleEllipsisText
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.DocumentAttachment
import dev.omnesis.android.transport.dto.DocumentCaption
import dev.omnesis.android.transport.dto.DocumentPreview
import dev.omnesis.android.transport.dto.DocumentSummary
import java.text.NumberFormat
import kotlin.coroutines.cancellation.CancellationException
import kotlin.math.max
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext

/** Where the views below get the small pictures the gateway keeps for documents. */
interface DocumentPictures {
    /** The encoded picture [preview] names. Throws when it cannot be had. */
    suspend fun imageData(preview: DocumentPreview): ByteArray

    /**
     * The picture of each document in [ids], for a view that knows its documents only by id, and
     * what a model wrote about it when [withDescriptions].
     */
    suspend fun forDocuments(ids: Collection<String>, withDescriptions: Boolean): Map<String, DocumentSummary>
}

/** Null outside a paired app and on a gateway that has no pictures to show (`StatusSnapshot.documentPictures`). */
val LocalDocumentPictures = staticCompositionLocalOf<DocumentPictures?> { null }

/** Whether documents show their pictures, and rows keep room for them. */
val showsDocumentPictures: Boolean
    @Composable @ReadOnlyComposable get() = LocalDocumentPictures.current != null

/** Longest side, in pixels, a picture is decoded to where it is shown large. */
private const val BANNER_PIXELS = 1400
private const val VIEWER_PIXELS = 2800

private const val MAX_ZOOM = 5f

/** Pages carry their heading at the top and photos their subject near the middle, so a crop keeps a bit above centre. */
private val CropAlignment = BiasAlignment(0f, -0.4f)

private sealed interface Picture {
    data object Loading : Picture
    data class Loaded(val bitmap: ImageBitmap) : Picture
    data object Missing : Picture
}

@Composable
private fun rememberPicture(preview: DocumentPreview, maxPixels: Int): Picture {
    val pictures = LocalDocumentPictures.current ?: return Picture.Missing
    // A preview or screenshot renders one frame, so it reads its in-memory picture in place.
    if (LocalInspectionMode.current) {
        return remember(pictures, preview, maxPixels) { runBlocking { load(pictures, preview, maxPixels) } }
    }
    val picture by produceState<Picture>(Picture.Loading, pictures, preview.url, preview.capturedAt, maxPixels) {
        value = Picture.Loading
        value = load(pictures, preview, maxPixels)
    }
    return picture
}

private suspend fun load(pictures: DocumentPictures, preview: DocumentPreview, maxPixels: Int): Picture = try {
    val bytes = pictures.imageData(preview)
    withContext(Dispatchers.Default) { decode(bytes, maxPixels) }?.let { Picture.Loaded(it) } ?: Picture.Missing
} catch (e: CancellationException) {
    throw e
} catch (_: Exception) {
    Picture.Missing
}

private fun decode(bytes: ByteArray, maxPixels: Int): ImageBitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    var sample = 1
    while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxPixels) sample *= 2
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
}

/**
 * The pictures of the documents in [ids], filling in as the gateway answers.
 * Only ids not asked about before are sent, so a list that grows does not ask
 * for the whole of it again. A document without a picture is simply absent.
 */
@Composable
fun rememberDocumentPictures(ids: Set<String>, withDescriptions: Boolean = false): Map<String, DocumentSummary> {
    val pictures = LocalDocumentPictures.current ?: return emptyMap()
    if (LocalInspectionMode.current) return remember(pictures, ids) { runBlocking { pictures.forDocuments(ids, withDescriptions) } }
    val found = remember(pictures) { mutableStateMapOf<String, DocumentSummary>() }
    val asked = remember(pictures) { mutableSetOf<String>() }
    LaunchedEffect(pictures, ids) {
        val missing = ids - asked
        if (missing.isEmpty()) return@LaunchedEffect
        try {
            found.putAll(pictures.forDocuments(missing, withDescriptions))
            asked += missing
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The rows keep their usual look; the next change of the list asks again.
        }
    }
    return found
}

/** What [PicturesFor] looked up, for the rows inside it. */
private val LocalRowPictures = compositionLocalOf<Map<String, DocumentSummary>> { emptyMap() }

/**
 * Looks up the pictures of every document a list shows, once for the whole list, for the
 * [DocumentRowPicture]s in [content] that know their document only by id.
 */
@Composable
fun PicturesFor(ids: Set<String>, content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalRowPictures provides rememberDocumentPictures(ids), content = content)
}

/** The picture [PicturesFor] found for a document, or null. */
@Composable
fun rowPicture(documentId: String?): DocumentPreview? = documentId?.let { LocalRowPictures.current[it]?.preview }

/** How large a document's picture is in front of its row, in a small card and in a list. */
val CompactRowPicture = 24.dp
val ListRowPicture = 40.dp

/**
 * The square in front of a document's row: its picture once that has loaded, else [icon]. It
 * keeps its [size] whatever it holds, so the rows of a list line up and none moves when a
 * picture arrives. Where no document shows a picture it is the [icon] alone, at the icon's own
 * size, or nothing when the row names none.
 */
@Composable
fun DocumentRowPicture(
    preview: DocumentPreview?,
    size: Dp,
    modifier: Modifier = Modifier,
    icon: (@Composable () -> Unit)? = null,
) {
    if (!showsDocumentPictures) {
        icon?.invoke()
        return
    }
    val pixels = with(LocalDensity.current) { size.roundToPx() }
    val picture = if (preview == null) Picture.Missing else rememberPicture(preview, pixels * 2)
    Box(modifier.size(size), contentAlignment = Alignment.Center) {
        if (picture is Picture.Loaded) {
            val shape = RoundedCornerShape(OmRadius.small)
            Image(
                bitmap = picture.bitmap,
                // The row names the document beside it.
                contentDescription = null,
                contentScale = ContentScale.Crop,
                alignment = CropAlignment,
                modifier = Modifier
                    .fillMaxSize()
                    .clip(shape)
                    .border(1.dp, OmTheme.colors.borderLight, shape)
                    .testTag("document.rowPicture"),
            )
        } else {
            if (icon != null) icon() else DocumentIcon(if (size > CompactRowPicture) 22.dp else 14.dp)
        }
    }
}

/** A document of which nothing is known that has an icon of its own. */
@Composable
private fun DocumentIcon(size: Dp) =
    Icon(Icons.Outlined.Description, contentDescription = null, tint = OmTheme.colors.textMuted, modifier = Modifier.size(size))

/**
 * A document's picture as a small tile in a row. With no picture to show,
 * including one that could not be loaded, [missing] stands in its place, and
 * by default nothing does.
 */
@Composable
fun DocumentPictureThumbnail(
    preview: DocumentPreview?,
    modifier: Modifier = Modifier,
    width: Dp = 64.dp,
    height: Dp = 44.dp,
    missing: @Composable () -> Unit = {},
) {
    val longestSide = with(LocalDensity.current) { max(width.roundToPx(), height.roundToPx()) }
    // Twice the tile's longest side, so a tall or wide picture stays sharp once cropped to fill it.
    val picture = if (preview == null) Picture.Missing else rememberPicture(preview, longestSide * 2)
    if (picture == Picture.Missing) {
        missing()
        return
    }
    val shape = RoundedCornerShape(OmRadius.small)
    Box(
        modifier
            .size(width, height)
            .clip(shape)
            .border(1.dp, OmTheme.colors.borderLight, shape)
            .testTag("document.picture"),
    ) {
        when (picture) {
            is Picture.Loaded -> Image(
                bitmap = picture.bitmap,
                // The row names the document beside it.
                contentDescription = null,
                contentScale = ContentScale.Crop,
                alignment = CropAlignment,
                modifier = Modifier.fillMaxSize(),
            )
            else -> PicturePlaceholder(Modifier.fillMaxSize())
        }
    }
}

/** The picture on the document's own page: the width of the page, opening full screen on tap. */
@Composable
fun DocumentPictureBanner(preview: DocumentPreview, title: String, modifier: Modifier = Modifier) {
    val picture = rememberPicture(preview, BANNER_PIXELS)
    if (picture == Picture.Missing) return
    var enlarged by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(OmRadius.medium)
    Box(
        modifier
            .fillMaxWidth()
            // A tall picture is cropped here, so the text below stays in reach; full screen shows all of it.
            .aspectRatio((preview.aspectRatio ?: 1.6f).coerceIn(0.9f, 3f))
            .clip(shape)
            .border(1.dp, OmTheme.colors.borderLight, shape)
            .clickable(
                enabled = picture is Picture.Loaded,
                role = Role.Button,
                onClickLabel = stringResource(R.string.document_picture_enlarge),
            ) { enlarged = true }
            .testTag("document.picture.banner"),
    ) {
        when (picture) {
            is Picture.Loaded -> Image(
                bitmap = picture.bitmap,
                contentDescription = stringResource(R.string.document_picture_of, title),
                contentScale = ContentScale.Crop,
                alignment = CropAlignment,
                modifier = Modifier.fillMaxSize(),
            )
            else -> PicturePlaceholder(Modifier.fillMaxSize())
        }
    }
    if (enlarged) {
        Dialog(
            onDismissRequest = { enlarged = false },
            properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
        ) {
            DocumentPictureViewer(preview, title, onClose = { enlarged = false })
        }
    }
}

/**
 * What a model wrote about a picture, headed and signed as such so it is never taken for the
 * document's own text. [compact] is for a card in a list.
 */
@Composable
fun ImageDescription(caption: DocumentCaption, modifier: Modifier = Modifier, compact: Boolean = false) {
    val c = OmTheme.colors
    Column(
        modifier.fillMaxWidth().testTag("document.imageDescription"),
        verticalArrangement = Arrangement.spacedBy(if (compact) 2.dp else 4.dp),
    ) {
        Text(
            stringResource(R.string.image_description_title),
            fontSize = if (compact) 11.sp else 13.sp,
            fontWeight = FontWeight.SemiBold,
            color = c.textSecondary,
            modifier = Modifier.semantics { heading() },
        )
        Text(caption.text, fontSize = if (compact) 12.sp else 14.sp, lineHeight = if (compact) 17.sp else 20.sp, color = c.textPrimary)
        Text(
            if (caption.model.isBlank()) {
                stringResource(R.string.image_description_byline_unnamed)
            } else {
                stringResource(R.string.image_description_byline, caption.model)
            },
            fontSize = if (compact) 10.5.sp else 12.sp,
            color = c.textMuted,
        )
    }
}

/** The whole picture on black: pinch to zoom, drag to look around, double-tap to zoom in and back out. */
@Composable
fun DocumentPictureViewer(preview: DocumentPreview, title: String, onClose: () -> Unit) {
    val picture = rememberPicture(preview, VIEWER_PIXELS)
    var zoom by remember { mutableFloatStateOf(1f) }
    var pan by remember { mutableStateOf(Offset.Zero) }
    var size by remember { mutableStateOf(IntSize.Zero) }
    fun move(newZoom: Float, newPan: Offset) {
        zoom = newZoom.coerceIn(1f, MAX_ZOOM)
        val limitX = size.width * (zoom - 1f) / 2f
        val limitY = size.height * (zoom - 1f) / 2f
        pan = Offset(newPan.x.coerceIn(-limitX, limitX), newPan.y.coerceIn(-limitY, limitY))
    }
    Box(
        Modifier
            .fillMaxSize()
            .background(Color.Black)
            .onSizeChanged { size = it }
            .pointerInput(Unit) {
                detectTapGestures(onDoubleTap = { if (zoom > 1f) move(1f, Offset.Zero) else move(2.5f, Offset.Zero) })
            }
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    do {
                        val event = awaitPointerEvent()
                        val pinching = event.changes.count { it.pressed } > 1
                        if (pinching || zoom > 1f) {
                            move(zoom * event.calculateZoom(), pan + event.calculatePan())
                            event.changes.forEach { if (it.positionChanged()) it.consume() }
                        }
                    } while (event.changes.any { it.pressed })
                }
            },
    ) {
        if (picture is Picture.Loaded) {
            Image(
                bitmap = picture.bitmap,
                contentDescription = stringResource(R.string.document_picture_of, title),
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer(scaleX = zoom, scaleY = zoom, translationX = pan.x, translationY = pan.y)
                    .testTag("document.picture.full"),
            )
        }
        Box(Modifier.fillMaxSize().safeDrawingPadding().padding(OmSpacing.sm)) {
            IconButton(
                onClick = onClose,
                modifier = Modifier.align(Alignment.TopEnd).background(Color.Black.copy(alpha = 0.55f), CircleShape),
            ) {
                Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.document_picture_close), tint = Color.White)
            }
        }
    }
}

/**
 * A document's attachments as tiles that open their own document: the picture
 * of those that have one, the file type's icon for the others. When [others]
 * more are not in [attachments], a last tile counts them and calls [onOpenOthers].
 */
@Composable
fun AttachmentPictures(
    attachments: List<DocumentAttachment>,
    onOpenDocument: (String) -> Unit,
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(),
    others: Int = 0,
    onOpenOthers: () -> Unit = {},
) {
    if (attachments.isEmpty()) return
    val c = OmTheme.colors
    val scale = pictureScale()
    val width = ATTACHMENT_WIDTH * scale
    val height = ATTACHMENT_HEIGHT * scale
    LazyRow(modifier.fillMaxWidth(), contentPadding = contentPadding, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        items(attachments, key = { it.id }) { attachment ->
            Column(
                Modifier
                    .width(width)
                    .clickable(role = Role.Button) { onOpenDocument(attachment.id) }
                    .testTag("document.attachmentPicture"),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                DocumentPictureThumbnail(attachment.preview, width = width, height = height) {
                    val shape = RoundedCornerShape(OmRadius.small)
                    Box(
                        Modifier
                            .size(width, height)
                            .clip(shape)
                            .background(c.bgSecondary)
                            .border(1.dp, c.borderLight, shape),
                        contentAlignment = Alignment.Center,
                    ) { FileTypeIcon(mimeType = attachment.mimeType, filename = attachment.title, size = 30.dp * scale) }
                }
                // The middle gives way, so the extension of a long name stays in sight.
                val name = attachment.displayName()
                MiddleEllipsisText(
                    name,
                    style = LocalTextStyle.current.copy(fontSize = 11.sp),
                    color = c.textSecondary,
                    modifier = Modifier.semantics { text = AnnotatedString(name) },
                )
            }
        }
        if (others > 0) {
            item("others") {
                val label = pluralStringResource(R.plurals.document_more_attachments, others, others)
                Box(
                    Modifier
                        .size(width, height)
                        .clip(RoundedCornerShape(OmRadius.small))
                        .background(c.bgTertiary)
                        .clickable(role = Role.Button, onClick = onOpenOthers)
                        .semantics { contentDescription = label }
                        .testTag("document.otherAttachments"),
                    contentAlignment = Alignment.Center,
                ) {
                    val count = "+" + NumberFormat.getIntegerInstance().format(others)
                    Text(
                        count,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = c.textSecondary,
                        modifier = Modifier.clearAndSetSemantics {},
                    )
                }
            }
        }
    }
}

/** The name to show for an attached file, which its source may not have given. */
@Composable
internal fun DocumentAttachment.displayName(): String = title.ifBlank { stringResource(R.string.document_attachment_untitled) }

private val ATTACHMENT_WIDTH = 104.dp
private val ATTACHMENT_HEIGHT = 78.dp

/** How far a picture grows with the reader's text size, so it still leaves the words their room. */
private const val MAX_PICTURE_SCALE = 1.5f

@Composable
private fun pictureScale(): Float = LocalDensity.current.fontScale.coerceIn(1f, MAX_PICTURE_SCALE)

/** The picture of a result found by what it shows: the evidence for the match, so larger than in other rows. */
@Composable
fun MatchedPictureThumbnail(preview: DocumentPreview?, modifier: Modifier = Modifier) {
    val scale = pictureScale()
    DocumentPictureThumbnail(preview, modifier, width = 96.dp * scale, height = 72.dp * scale)
}

/** Says a search result was found by what its picture shows rather than by words. */
@Composable
fun MatchedByImageBadge(modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    Row(
        modifier
            .clip(RoundedCornerShape(OmRadius.pill))
            .background(c.accent.copy(alpha = 0.12f))
            .padding(horizontal = 7.dp, vertical = 2.dp)
            .testTag("search.matchedByImage"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(Icons.Outlined.ImageSearch, contentDescription = null, tint = c.accent, modifier = Modifier.size(12.dp))
        Text(
            stringResource(R.string.document_picture_matched),
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            color = c.accent,
            maxLines = 1,
        )
    }
}

@Composable
private fun PicturePlaceholder(modifier: Modifier) {
    val base = OmTheme.colors.bgTertiary
    if (LocalInspectionMode.current) {
        Box(modifier.background(base))
        return
    }
    val alpha by rememberInfiniteTransition(label = "picture").animateFloat(
        initialValue = 0.45f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(durationMillis = 900), RepeatMode.Reverse),
        label = "picture",
    )
    Box(modifier.graphicsLayer { this.alpha = alpha }.background(base))
}
