package com.margelo.nitro.app.richtext

import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.method.LinkMovementMethod
import android.text.style.BackgroundColorSpan
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.LineHeightSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.util.TypedValue
import android.view.View
import android.widget.TextView
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.invoke
import com.margelo.nitro.renderer.ActivityAttachment
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.LayoutNode
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.ceil

/**
 * A wrapping TextView whose content is a list of styled runs. Mirrors the renderer's
 * HybridLabel (measurement, font scaling, line height) with a Spannable instead of a String.
 */
class HybridRichText
private constructor(private val label: TextView, override val nativeState: ViewState) :
  HybridRichTextSpec(), NativeView, ViewOperations by nativeState, ActivityAttachment {
  init {
    nativeState.bind(this)
    AndroidHost.register(this)
  }

  private var needsContentUpdate = false

  override var spans: Array<RichSpan> = emptyArray()
    set(value) {
      field = value
      needsContentUpdate = true
    }

  override var color: Double = 0x000000ff.toDouble()
    set(value) {
      field = value
      label.setTextColor(ViewState.colorToArgb(value))
    }

  override var linkColor: Double = 0x0a84ffff.toDouble()
    set(value) {
      field = value
      needsContentUpdate = true
    }

  override var codeColor: Double = 0x000000ff.toDouble()
    set(value) {
      field = value
      needsContentUpdate = true
    }

  override var codeBackground: Double = 0x00000000.toDouble()
    set(value) {
      field = value
      needsContentUpdate = true
    }

  override var fontSize: Double = 17.0
    set(value) {
      require(value.isFinite() && value > 0) { "fontSize must be positive and finite." }
      field = value
      label.textSize = value.toFloat()
      needsContentUpdate = true
    }

  override var lineHeight: Double? = null
    set(value) {
      if (value != null) require(value.isFinite() && value > 0) { "lineHeight must be positive and finite." }
      field = value
      needsContentUpdate = true
    }

  override var bold: Boolean = false
    set(value) {
      field = value
      label.typeface = if (value) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
      needsContentUpdate = true
    }

  override var onLinkPress: Callback<(url: String) -> Unit>? = null

  override fun onActivityAttached(activity: androidx.fragment.app.FragmentActivity) {
    val pixels = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, fontSize.toFloat(), label.resources.displayMetrics)
    if (label.textSize != pixels) label.setTextSize(TypedValue.COMPLEX_UNIT_PX, pixels)
    rebuild()
  }

  override fun onActivityDetached() {}

  override fun afterUpdate() {
    nativeState.afterUpdate()
    if (needsContentUpdate) {
      needsContentUpdate = false
      rebuild()
    }
  }

  private fun rebuild() {
    val content = SpannableStringBuilder()
    var hasLinks = false
    for (span in spans) {
      val start = content.length
      content.append(span.text)
      val end = content.length
      if (start == end) continue
      val bold = span.bold == true
      val italic = span.italic == true
      if (bold || italic) {
        val style = when {
          bold && italic -> Typeface.BOLD_ITALIC
          bold -> Typeface.BOLD
          else -> Typeface.ITALIC
        }
        content.setSpan(StyleSpan(style), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      if (span.code == true) {
        content.setSpan(TypefaceSpan("monospace"), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        // Monospace glyphs run wide; shrink them a little so inline code sits with the body text.
        content.setSpan(RelativeSizeSpan(0.9f), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        content.setSpan(ForegroundColorSpan(ViewState.colorToArgb(codeColor)), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        content.setSpan(BackgroundColorSpan(ViewState.colorToArgb(codeBackground)), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      if (span.strike == true) {
        content.setSpan(StrikethroughSpan(), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      val url = span.link
      if (!url.isNullOrEmpty()) {
        hasLinks = true
        content.setSpan(LinkSpan(url, ViewState.colorToArgb(linkColor)) { onLinkPress?.invoke(it) }, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
    }
    val height = lineHeight
    if (height != null && content.isNotEmpty()) {
      val pixels = ceil(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, height.toFloat(), label.resources.displayMetrics)).toInt()
      content.setSpan(FixedLineHeightSpan(pixels), 0, content.length, Spanned.SPAN_INCLUSIVE_INCLUSIVE)
    }
    // LinkMovementMethod makes the TextView consume touches, so only enable it when there is something to tap.
    label.movementMethod = if (hasLinks) LinkMovementMethod.getInstance() else null
    label.text = content
    nativeState.layoutNode.markDirty()
  }

  companion object : HybridRichTextSpec.Companion {
    override fun constructor(): HybridRichText {
      val label = TextView(AndroidHost.context)
      label.setTextColor(Color.BLACK)
      label.textSize = 17f
      label.includeFontPadding = false
      label.highlightColor = Color.TRANSPARENT
      val state = ViewState(label, measureText(label))
      return HybridRichText(label, state)
    }
  }
}

private class LinkSpan(private val url: String, private val linkColor: Int, private val onPress: (String) -> Unit) :
  ClickableSpan() {
  override fun onClick(widget: View) = onPress(url)

  override fun updateDrawState(paint: TextPaint) {
    paint.color = linkColor
    paint.isUnderlineText = true
  }
}

/** Same algorithm as the renderer's TextLineHeightSpan (internal there). */
private class FixedLineHeightSpan(private val pixels: Int) : LineHeightSpan {
  override fun chooseHeight(
    text: CharSequence,
    start: Int,
    end: Int,
    spanStartVertical: Int,
    lineVertical: Int,
    metrics: Paint.FontMetricsInt,
  ) {
    val leading = pixels - (metrics.descent - metrics.ascent)
    val above = ceil(leading / 2.0).toInt()
    metrics.ascent -= above
    metrics.descent += leading - above
    if (start == 0) metrics.top = metrics.ascent
    if (end == text.length) metrics.bottom = metrics.descent
  }
}

/** Same contract as the renderer's internal textMeasure: measure the content box in points, packed as two floats. */
private fun measureText(label: TextView): LayoutNode.Measure =
  LayoutNode.Measure { width, widthMode, height, heightMode ->
    val density = label.resources.displayMetrics.density
    val left = label.paddingLeft
    val top = label.paddingTop
    val right = label.paddingRight
    val bottom = label.paddingBottom
    label.setPadding(0, 0, 0, 0)
    label.measure(measureSpec(width, widthMode, density), measureSpec(height, heightMode, density))
    val measuredWidth = label.measuredWidth / density
    val measuredHeight = label.measuredHeight / density
    label.setPadding(left, top, right, bottom)
    (measuredWidth.toRawBits().toLong() shl 32) or (measuredHeight.toRawBits().toLong() and 0xffffffffL)
  }

private fun measureSpec(value: Float, mode: Int, density: Float): Int {
  val pixels = if (mode == 0) 0 else ceil(value * density).toInt().coerceAtLeast(0)
  val androidMode = when (mode) {
    0 -> View.MeasureSpec.UNSPECIFIED
    1 -> View.MeasureSpec.EXACTLY
    else -> View.MeasureSpec.AT_MOST
  }
  return View.MeasureSpec.makeMeasureSpec(pixels, androidMode)
}
