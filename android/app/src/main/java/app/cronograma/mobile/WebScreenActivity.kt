package app.cronograma.mobile

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.graphics.Color
import android.os.Bundle
import android.util.Log
import android.webkit.*
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** What the reused web screens can do with the phone's database. */
class Bridge(private val store: Store, private val activity: ComponentActivity) {
    /** Offers a text file to other apps: save it to Drive, send it, and so on. */
    @JavascriptInterface
    fun share(name: String, text: String, type: String): Boolean = runCatching {
        val folder = File(activity.cacheDir, "shared").apply { mkdirs() }
        folder.listFiles()?.forEach { it.delete() }
        val file = File(folder, File(name).name).apply { writeText(text) }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)
        val send = Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri)
            .putExtra(Intent.EXTRA_TITLE, file.name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = ClipData.newRawUri(file.name, uri)
        activity.runOnUiThread { activity.startActivity(Intent.createChooser(send, file.name)) }
    }.onFailure { Log.e("CronoProof", "share failed", it) }.isSuccess

    /** After a backup is restored, so the account isn't merged back over it. */
    @JavascriptInterface
    fun signOut() = Cloud.signOut(activity)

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

    // A web page asking for a file gets Android's file picker
    private var chosen: ValueCallback<Array<Uri>>? = null
    private val picker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        chosen?.onReceiveValue(uri?.let { arrayOf(it) })
        chosen = null
    }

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
            addJavascriptInterface(Bridge(Store.get(context), this@WebScreenActivity), "CronoAndroid")
            webViewClient = object : WebViewClient() {
                // Only files inside the app: anything else gets an empty answer
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) =
                    assets.shouldInterceptRequest(request.url)
                        ?: if (request.url.toString().startsWith("$origin/")) null
                        else WebResourceResponse("text/plain", "utf-8", "".byteInputStream())
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = !request.url.toString().startsWith("$origin/")
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                    chosen?.onReceiveValue(null)
                    chosen = callback
                    // Downloads and cloud folders don't all label .json files as JSON
                    picker.launch(arrayOf("*/*"))
                    return true
                }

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
        AppScope.launch { Day.run(applicationContext, repack = true) }
    }
}
