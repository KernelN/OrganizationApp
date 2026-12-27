package app.cronograma.mobile

import android.annotation.SuppressLint
import android.graphics.Color
import android.os.Bundle
import android.util.Log
import android.webkit.*
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** What the reused web screens can do with the phone's database. */
class Bridge(private val store: Store) {
    @JavascriptInterface
    fun getAll(collection: String): String =
        JSONArray(store.records().all(collection).map { JSONObject().put("id", it.id).put("data", it.json()) }).toString()

    @JavascriptInterface
    fun get(collection: String, id: String): String? = store.records().get(collection, id)?.data

    @JavascriptInterface
    fun write(changes: String): Boolean = runCatching { store.write(JSONArray(changes)) }
        .onFailure { Log.e("CronoProof", "write failed", it) }
        .isSuccess
}

/**
 * One of the web app's screens, from files inside the app. Requests to anywhere
 * else are refused, so nothing here can load from, or send to, the internet.
 */
class WebScreenActivity : ComponentActivity() {
    private val origin = "https://appassets.androidplatform.net"

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val route = intent.getStringExtra("route") ?: "tags"
        title = route.replaceFirstChar { it.uppercase() }
        val assets = WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()

        val web = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#121318"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            addJavascriptInterface(Bridge(Store.get(context)), "CronoAndroid")
            webViewClient = object : WebViewClient() {
                // Only files inside the app: anything else gets an empty answer
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) =
                    assets.shouldInterceptRequest(request.url)
                        ?: if (request.url.toString().startsWith("$origin/")) null
                        else WebResourceResponse("text/plain", "utf-8", "".byteInputStream())
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = !request.url.toString().startsWith("$origin/")
            }
            webChromeClient = object : WebChromeClient() {
                override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                    Log.i("CronoWeb", "${message.messageLevel()} ${message.message()}")
                    return true
                }
            }
            loadUrl("$origin/assets/web/index.html#/$route")
        }
        // Keeps the page clear of the title bar and the system bars
        val frame = android.widget.FrameLayout(this).apply {
            fitsSystemWindows = true
            addView(web)
        }
        setContentView(frame)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else finish()
            }
        })
    }

    /** Tags changed here can change the plan and the widget. */
    override fun onPause() {
        super.onPause()
        ProofScope.launch { Day.run(applicationContext) }
    }
}
