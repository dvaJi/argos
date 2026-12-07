package com.margelo.nitro.app.device

import android.content.Intent
import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer

/**
 * Collects `argos://` links: the one that launched the Activity (read once from JavaScript)
 * and later ones delivered to the running Activity (`singleTop`), passed to the listener.
 */
object DeviceLinks : NitroActivityInitializer {
  private const val SCHEME = "argos"

  @Volatile private var launchUrl: String? = null

  @Volatile var listener: ((String) -> Unit)? = null

  override fun onCreate(activity: NitroActivity) {
    linkOf(activity.intent)?.let { launchUrl = it }
    activity.addOnNewIntentListener { intent ->
      val url = linkOf(intent) ?: return@addOnNewIntentListener
      val current = listener
      if (current != null) {
        current(url)
      } else {
        launchUrl = url
      }
    }
  }

  @Synchronized
  fun takeLaunchUrl(): String? {
    val url = launchUrl
    launchUrl = null
    return url
  }

  private fun linkOf(intent: Intent?): String? {
    val data = intent?.data ?: return null
    return if (data.scheme == SCHEME) data.toString() else null
  }
}
