package com.margelo.nitro.app.device

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.util.Base64
import android.view.HapticFeedbackConstants
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import android.media.ExifInterface
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.invoke
import com.margelo.nitro.renderer.AndroidHost
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlin.math.max
import kotlin.math.roundToInt

class HybridDevice : HybridDeviceSpec() {
  override var onLink: Callback<(url: String) -> Unit>? = null
    set(value) {
      field = value
      DeviceLinks.listener = value?.let { callback -> { url: String -> callback.invoke(url) } }
    }

  override fun openUrl(url: String): Boolean {
    val activity = AndroidHost.activity
    return try {
      activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
      true
    } catch (_: ActivityNotFoundException) {
      false
    }
  }

  override fun copyText(text: String) {
    val activity = AndroidHost.activity
    activity.runOnUiThread {
      val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
      clipboard.setPrimaryClip(ClipData.newPlainText("Argos", text))
    }
  }

  override fun haptic(kind: Haptic) {
    val activity = AndroidHost.activity
    val effect =
      when (kind) {
        Haptic.SELECT -> HapticFeedbackConstants.CONTEXT_CLICK
        Haptic.HOLD -> HapticFeedbackConstants.LONG_PRESS
      }
    activity.runOnUiThread { activity.window.decorView.performHapticFeedback(effect) }
  }

  override fun readText(): Promise<String?> {
    val promise = Promise<String?>()
    val activity = AndroidHost.activity
    activity.runOnUiThread {
      try {
        val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = clipboard.primaryClip
        val text = if (clip != null && clip.itemCount > 0) clip.getItemAt(0).coerceToText(activity)?.toString() else null
        promise.resolve(text)
      } catch (error: Exception) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun pickImage(maxSize: Double, quality: Double): Promise<PickedImage?> {
    val promise = Promise<PickedImage?>()
    val activity = AndroidHost.activity
    activity.runOnUiThread {
      // A one-off registration: the picker can open from any screen, after the Activity started.
      val key = "argos-pick-image-${requests.incrementAndGet()}"
      var launcher: androidx.activity.result.ActivityResultLauncher<PickVisualMediaRequest>? = null
      launcher =
        activity.activityResultRegistry.register(key, ActivityResultContracts.PickVisualMedia()) { uri ->
          launcher?.unregister()
          if (uri == null) {
            promise.resolve(null)
            return@register
          }
          thread(name = "argos-pick-image") {
            try {
              promise.resolve(encode(activity, uri, maxSize.toInt().coerceAtLeast(64), quality.toInt().coerceIn(1, 100)))
            } catch (error: Throwable) {
              promise.reject(error)
            }
          }
        }
      launcher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    }
    return promise
  }

  override fun takeLaunchUrl(): String? = DeviceLinks.takeLaunchUrl()

  /** Decodes at a reduced size, applies the EXIF rotation, scales to `maxSize` and re-encodes as JPEG. */
  private fun encode(context: Context, uri: Uri, maxSize: Int, quality: Int): PickedImage {
    val resolver = context.contentResolver
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    val longest = max(bounds.outWidth, bounds.outHeight)
    require(longest > 0) { "That file isn't an image the phone can read." }
    var sample = 1
    while (longest / (sample * 2) >= maxSize) {
      sample *= 2
    }
    val decoded =
      resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
        ?: error("Couldn't open the photo.")
    val rotation =
      resolver.openInputStream(uri)?.use {
        when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
          ExifInterface.ORIENTATION_ROTATE_90 -> 90f
          ExifInterface.ORIENTATION_ROTATE_180 -> 180f
          ExifInterface.ORIENTATION_ROTATE_270 -> 270f
          else -> 0f
        }
      } ?: 0f
    val scale = minOf(1f, maxSize.toFloat() / max(decoded.width, decoded.height))
    val matrix = Matrix().apply {
      postScale(scale, scale)
      postRotate(rotation)
    }
    val output = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
    val bytes = ByteArrayOutputStream()
    output.compress(Bitmap.CompressFormat.JPEG, quality, bytes)
    val name = (uri.lastPathSegment?.substringAfterLast('/') ?: "photo").substringBeforeLast('.') + ".jpg"
    val result =
      PickedImage(
        base64 = Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP),
        mimeType = "image/jpeg",
        name = name,
        width = output.width.toDouble(),
        height = output.height.toDouble(),
      )
    if (output !== decoded) {
      output.recycle()
    }
    decoded.recycle()
    return result
  }

  companion object : HybridDeviceSpec.Companion {
    private val requests = AtomicInteger()

    override fun constructor() = HybridDevice()
  }
}
