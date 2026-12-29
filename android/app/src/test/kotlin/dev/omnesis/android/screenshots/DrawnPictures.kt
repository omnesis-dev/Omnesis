// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.Typeface
import dev.omnesis.android.transport.dto.DocumentCaption
import dev.omnesis.android.transport.dto.DocumentPreview
import dev.omnesis.android.transport.dto.DocumentSummary
import dev.omnesis.android.ui.document.DocumentPictures
import java.io.ByteArrayOutputStream
import java.util.Random

/** Pictures drawn for the screenshots, each standing in for a photo or a page an owner might have. */
enum class DrawnPicture(val width: Int, val height: Int, private val draw: (Canvas, Float, Float) -> Unit) {
    HARBOUR(768, 512, ::harbour),
    BICYCLE(768, 576, ::bicycle),
    RECEIPT(480, 768, ::receipt),
    WHITEBOARD(768, 480, ::whiteboard),
    INVOICE(543, 768, ::invoice),
    ;

    val url get() = "/documents/${name.lowercase()}/preview"

    val preview get() = DocumentPreview(url, "image/png", width, height, "2026-03-04T07:00:00Z")

    fun png(): ByteArray {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        draw(Canvas(bitmap), width.toFloat(), height.toFloat())
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }
}

/** Serves the drawn pictures, and those of [cited] documents by id with any [captions]. Any other url fails, as a deleted picture does. */
class DrawnPictures(
    private val cited: Map<String, DrawnPicture> = emptyMap(),
    private val captions: Map<String, DocumentCaption> = emptyMap(),
) : DocumentPictures {
    override suspend fun imageData(preview: DocumentPreview): ByteArray = DrawnPicture.entries.first { it.url == preview.url }.png()

    override suspend fun forDocuments(ids: Collection<String>, withDescriptions: Boolean): Map<String, DocumentSummary> =
        cited.filterKeys(ids::contains).mapValues { (id, picture) -> DocumentSummary(id, picture.preview, captions[id].takeIf { withDescriptions }) }
}

private fun paint(color: Int, width: Float = 0f) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = color
    if (width > 0) {
        style = Paint.Style.STROKE
        strokeWidth = width
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
}

private fun vertical(from: Float, to: Float, vararg colors: Int) =
    Paint().apply { shader = LinearGradient(0f, from, 0f, to, colors, null, Shader.TileMode.CLAMP) }

private fun polygon(vararg points: Float) = Path().apply {
    moveTo(points[0], points[1])
    for (i in 2 until points.size step 2) lineTo(points[i], points[i + 1])
    close()
}

private fun hex(value: Long) = value.toInt()

private fun harbour(c: Canvas, w: Float, h: Float) {
    val sea = h * 0.58f
    c.drawRect(0f, 0f, w, sea, vertical(0f, sea, hex(0xFF2B3A67), hex(0xFFB5577B), hex(0xFFF6A55C), hex(0xFFFFD98A)))
    val glow = Paint().apply { shader = RadialGradient(w * 0.66f, sea - 26f, 210f, hex(0xCCFFF3C4), 0x00FFF3C4, Shader.TileMode.CLAMP) }
    c.drawRect(0f, 0f, w, sea, glow)
    c.drawCircle(w * 0.66f, sea - 26f, 34f, paint(hex(0xFFFFF6D6)))
    c.drawPath(polygon(0f, sea, 0f, sea - 74f, 110f, sea - 120f, 230f, sea - 62f, 330f, sea - 88f, 460f, sea - 18f, 520f, sea), paint(hex(0xFF5B3A5E)))
    c.drawRect(0f, sea, w, h, vertical(sea, h, hex(0xFFE08A5B), hex(0xFF6B4A73), hex(0xFF1D2746)))
    val random = Random(4)
    repeat(120) {
        val y = sea + 6 + random.nextFloat() * (h - sea)
        val spread = 40 + (y - sea) * 0.9f
        val x = w * 0.66f + (random.nextFloat() - 0.5f) * spread * 2
        val length = 14 + random.nextFloat() * 36
        c.drawLine(x, y, x + length, y, paint(Color.argb(150, 255, 224, 160), 2.5f))
    }
    fun boat(x: Float, y: Float, s: Float) {
        c.drawPath(polygon(x - 62 * s, y, x + 66 * s, y - 4 * s, x + 46 * s, y + 24 * s, x - 48 * s, y + 24 * s), paint(hex(0xFF17192B)))
        c.drawLine(x, y, x, y - 150 * s, paint(hex(0xFF17192B), 4 * s))
        c.drawPath(polygon(x + 5 * s, y - 146 * s, x + 5 * s, y - 14 * s, x + 58 * s, y - 14 * s), paint(hex(0xFFF3E3D0)))
        c.drawPath(polygon(x - 5 * s, y - 128 * s, x - 5 * s, y - 14 * s, x - 44 * s, y - 14 * s), paint(hex(0xFFD9BFAE)))
    }
    boat(w * 0.34f, sea + 78, 1.15f)
    boat(w * 0.86f, sea + 26, 0.55f)
    boat(w * 0.12f, sea + 18, 0.42f)
}

private fun bicycle(c: Canvas, w: Float, h: Float) {
    c.drawRect(0f, 0f, w, h, vertical(0f, h, hex(0xFFD98E73), hex(0xFFC4745A)))
    val mortar = paint(hex(0x55F2D9C8), 3f)
    for (row in 0..12) {
        val y = row * 36f
        c.drawLine(0f, y, w, y, mortar)
        var x = if (row % 2 == 0) 0f else 45f
        while (x < w) { c.drawLine(x, y, x, y + 36, mortar); x += 90 }
    }
    c.drawRect(0f, h * 0.76f, w, h, vertical(h * 0.76f, h, hex(0xFFB9B3A8), hex(0xFF8D877C)))
    c.drawRect(90f, 40f, 260f, 230f, paint(hex(0xFFF4EFE6)))
    c.drawRect(102f, 52f, 248f, 218f, vertical(52f, 218f, hex(0xFF7FB2C9), hex(0xFFCFE6EA)))
    c.drawLine(175f, 52f, 175f, 218f, paint(hex(0xFFF4EFE6), 8f))
    c.drawLine(102f, 135f, 248f, 135f, paint(hex(0xFFF4EFE6), 8f))
    val ground = h * 0.86f
    c.drawOval(170f, ground - 10, 640f, ground + 26, paint(0x44000000))
    val r = 98f
    val back = 270f to ground - r
    val front = 540f to ground - r
    for ((x, y) in listOf(back, front)) {
        c.drawCircle(x, y, r, paint(hex(0xFF23262B), 11f))
        for (i in 0 until 12) {
            val a = Math.PI * i / 6
            c.drawLine(x, y, x + (r - 6) * Math.cos(a).toFloat(), y + (r - 6) * Math.sin(a).toFloat(), paint(hex(0xAAEDEDED), 1.6f))
        }
        c.drawCircle(x, y, 9f, paint(hex(0xFF23262B)))
    }
    val frame = paint(hex(0xFF1F7A6B), 12f)
    val crank = 390f to ground - 92
    val seat = 350f to ground - 232
    val head = 500f to ground - 226
    c.drawLine(back.first, back.second, crank.first, crank.second, frame)
    c.drawLine(back.first, back.second, seat.first, seat.second, frame)
    c.drawLine(crank.first, crank.second, seat.first, seat.second, frame)
    c.drawLine(seat.first, seat.second, head.first, head.second, frame)
    c.drawLine(crank.first, crank.second, head.first, head.second, frame)
    c.drawLine(front.first, front.second, 488f, ground - 268, frame)
    c.drawLine(488f, ground - 268, 528f, ground - 288, paint(hex(0xFF23262B), 11f))
    c.drawLine(350f, ground - 232, 342f, ground - 262, frame)
    c.drawRoundRect(302f, ground - 278, 384f, ground - 258, 12f, 12f, paint(hex(0xFF5A3825)))
    c.drawCircle(crank.first, crank.second, 22f, paint(hex(0xFF23262B), 6f))
    c.drawRoundRect(520f, ground - 278, 620f, ground - 206, 8f, 8f, paint(hex(0xFFB88A4E)))
    for (i in 0..5) c.drawLine(528f + i * 17, ground - 274, 528f + i * 17, ground - 210, paint(hex(0x66503515), 3f))
    val flowers = listOf(hex(0xFFF2C94C), hex(0xFFE86A6A), hex(0xFFF7F3EA), hex(0xFFE86A6A), hex(0xFFF2C94C))
    flowers.forEachIndexed { i, colour ->
        c.drawCircle(535f + i * 19, ground - 292 - (i % 2) * 14, 13f, paint(colour))
        c.drawCircle(535f + i * 19, ground - 292 - (i % 2) * 14, 5f, paint(hex(0xFF8A5A1E)))
    }
}

private fun text(size: Float, color: Int, bold: Boolean = false, mono: Boolean = false) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = color
    textSize = size
    typeface = Typeface.create(if (mono) Typeface.MONOSPACE else Typeface.SANS_SERIF, if (bold) Typeface.BOLD else Typeface.NORMAL)
}

private fun receipt(c: Canvas, w: Float, h: Float) {
    c.drawRect(0f, 0f, w, h, vertical(0f, h, hex(0xFF7A5336), hex(0xFF54371F)))
    for (i in 0..7) c.drawLine(0f, i * 105f + 20, w, i * 105f + 6, paint(hex(0x33200F05), 4f))
    c.save()
    c.rotate(-3f, w / 2, h / 2)
    c.drawRect(82f, 44f, 408f, 738f, paint(0x55000000))
    c.drawRect(74f, 34f, 400f, 728f, paint(hex(0xFFFBF8F1)))
    val ink = hex(0xFF2B2B2B)
    c.drawText("STELLAR SOUND", 122f, 96f, text(29f, ink, bold = true))
    c.drawText("42 Example Street", 143f, 126f, text(20f, ink))
    val lines = listOf("Cable 5m" to "18.00", "Mic stand" to "46.50", "Strings" to "12.90", "Adapter" to "9.40")
    lines.forEachIndexed { i, (name, price) ->
        c.drawText(name, 98f, 206f + i * 46, text(23f, ink, mono = true))
        c.drawText(price, 296f, 206f + i * 46, text(23f, ink, mono = true))
    }
    c.drawLine(98f, 380f, 376f, 380f, paint(ink, 2f))
    c.drawText("TOTAL", 98f, 426f, text(30f, ink, bold = true))
    c.drawText("86.80", 284f, 426f, text(30f, ink, bold = true))
    val random = Random(7)
    var x = 110f
    while (x < 360) { val bar = 2 + random.nextInt(6); c.drawRect(x, 560f, x + bar, 650f, paint(ink)); x += bar + 3 + random.nextInt(5) }
    c.restore()
}

private fun whiteboard(c: Canvas, w: Float, h: Float) {
    c.drawRect(0f, 0f, w, h, vertical(0f, h, hex(0xFFBFC6C9), hex(0xFF9AA3A8)))
    c.drawRoundRect(34f, 26f, w - 34, h - 40, 10f, 10f, paint(hex(0xFFDADFE1)))
    c.drawRect(46f, 38f, w - 46, h - 54, Paint().apply { shader = LinearGradient(0f, 0f, w, h, hex(0xFFFFFFFF), hex(0xFFEFF3F4), Shader.TileMode.CLAMP) })
    val blue = hex(0xFF2458B8)
    val red = hex(0xFFC93B3B)
    val green = hex(0xFF2B8A57)
    c.drawText("Kickoff plan", 80f, 96f, text(38f, blue, bold = true))
    c.drawLine(80f, 108f, 300f, 111f, paint(blue, 4f))
    fun box(x: Float, label: String, colour: Int) {
        c.drawRoundRect(x, 160f, x + 160, 234f, 12f, 12f, paint(colour, 5f))
        c.drawText(label, x + 24, 206f, text(27f, colour))
    }
    box(80f, "Design", blue)
    box(302f, "Build", green)
    box(524f, "Launch", red)
    for (x in listOf(246f, 468f)) {
        c.drawLine(x, 197f, x + 46, 197f, paint(hex(0xFF333333), 4f))
        c.drawLine(x + 46, 197f, x + 32, 186f, paint(hex(0xFF333333), 4f))
        c.drawLine(x + 46, 197f, x + 32, 208f, paint(hex(0xFF333333), 4f))
    }
    listOf("book the room", "invite Jamie", "test the demo").forEachIndexed { i, line ->
        c.drawText("- $line", 90f, 294f + i * 38, text(26f, hex(0xFF333333)))
    }
    val chart = Path().apply { moveTo(470f, 380f); cubicTo(520f, 370f, 560f, 330f, 600f, 320f); cubicTo(630f, 312f, 650f, 280f, 680f, 270f) }
    c.drawPath(chart, paint(red, 5f))
    c.drawLine(462f, 268f, 462f, 390f, paint(hex(0xFF333333), 4f))
    c.drawLine(462f, 390f, 690f, 390f, paint(hex(0xFF333333), 4f))
}

private fun invoice(c: Canvas, w: Float, h: Float) {
    c.drawRect(0f, 0f, w, h, paint(Color.WHITE))
    c.drawRect(0f, 0f, w, 92f, paint(hex(0xFF1F4E5F)))
    c.drawText("Studio Northstar", 36f, 58f, text(31f, Color.WHITE, bold = true))
    c.drawText("Invoice 0042", 36f, 142f, text(25f, hex(0xFF1F4E5F), bold = true))
    c.drawText("Maya Reeves, 42 Example Street", 36f, 172f, text(17f, hex(0xFF555555)))
    c.drawRect(36f, 210f, w - 36, 244f, paint(hex(0xFFE3EDF0)))
    listOf("Room hire, two days" to "420.00", "Projector" to "60.00", "Catering for eight" to "184.00").forEachIndexed { i, (name, price) ->
        val y = 280f + i * 40
        c.drawText(name, 46f, y, text(18f, hex(0xFF333333)))
        c.drawText(price, w - 116, y, text(18f, hex(0xFF333333)))
        c.drawLine(36f, y + 14, w - 36, y + 14, paint(hex(0xFFDDDDDD), 1.5f))
    }
    c.drawText("Total  664.00", w - 210, 440f, text(24f, hex(0xFF1F4E5F), bold = true))
    for (i in 0..4) c.drawRect(36f, 540f + i * 22, w - 36 - (i % 3) * 60, 547f + i * 22, paint(hex(0xFFE2E2E2)))
}
