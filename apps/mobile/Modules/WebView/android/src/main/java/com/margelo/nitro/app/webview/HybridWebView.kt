package com.margelo.nitro.app.webview

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.fragment.app.FragmentActivity
import com.margelo.nitro.renderer.ActivityAttachment
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState

/**
 * An embedded WebView with no file/content access. Artifacts load inline HTML; a
 * future browser section can load a URL and choose whether links stay in-app.
 */
@SuppressLint("SetJavaScriptEnabled")
class HybridWebView
private constructor(
  private val webView: WebView,
  override val nativeState: ViewState,
) : HybridWebViewSpec(), NativeView, ViewOperations by nativeState, ActivityAttachment {
  init {
    nativeState.bind(this)
    AndroidHost.register(this)
  }

  private var needsReload = false

  override var html: String = ""
    set(value) {
      field = value
      needsReload = true
    }

  override var url: String = ""
    set(value) {
      field = value
      needsReload = true
    }

  override var javaScriptEnabled: Boolean = true
    set(value) {
      field = value
      webView.settings.javaScriptEnabled = value
      needsReload = true
    }

  override var linkHandling: WebViewLinkHandling = WebViewLinkHandling.EXTERNAL

  override fun onActivityAttached(activity: FragmentActivity) {}

  override fun onActivityDetached() {}

  override fun afterUpdate() {
    nativeState.afterUpdate()
    if (needsReload) {
      needsReload = false
      reload()
    }
  }

  private fun reload() {
    if (html.isNotEmpty()) {
      webView.loadDataWithBaseURL(BASE_URL, html, "text/html", "utf-8", null)
    } else if (url.isNotEmpty()) {
      webView.loadUrl(url)
    }
  }

  companion object : HybridWebViewSpec.Companion {
    private const val BASE_URL = "https://artifact.local/"

    override fun constructor(): HybridWebView {
      val webView = WebView(AndroidHost.context)
      webView.settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        allowFileAccess = false
        allowContentAccess = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        javaScriptCanOpenWindowsAutomatically = false
        setSupportMultipleWindows(false)
        builtInZoomControls = false
        displayZoomControls = false
        mediaPlaybackRequiresUserGesture = true
      }
      webView.setBackgroundColor(Color.TRANSPARENT)
      val hybrid = HybridWebView(webView, ViewState(webView))
      webView.webViewClient =
        object : WebViewClient() {
          override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            val scheme = uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") {
              return true
            }
            // Never navigate away from the inline document's synthetic origin.
            if (uri.host == "artifact.local") {
              return true
            }
            if (hybrid.linkHandling == WebViewLinkHandling.INTERNAL) {
              return false
            }
            return try {
              AndroidHost.activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
              true
            } catch (_: Exception) {
              true
            }
          }
        }
      return hybrid
    }
  }
}
