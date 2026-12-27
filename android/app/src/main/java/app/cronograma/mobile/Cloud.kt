package app.cronograma.mobile

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom

/** Sign-in and the two database calls, straight to Supabase. */
object Cloud {
    private const val REDIRECT = "app.cronograma.mobile://auth"
    private const val COLUMNS = "collection,id,data,deleted,edited_at,seq"
    private val refreshing = Mutex()

    private fun prefs(context: Context) = context.getSharedPreferences("cloud", Context.MODE_PRIVATE)
    private fun url(context: Context) = prefs(context).getString("url", null) ?: BuildConfig.SUPABASE_URL
    private fun key(context: Context) = prefs(context).getString("key", null) ?: BuildConfig.SUPABASE_KEY

    fun configured(context: Context) = url(context).isNotEmpty() && key(context).isNotEmpty()
    fun userId(context: Context): String? = prefs(context).getString("user_id", null)
    fun email(context: Context): String = prefs(context).getString("email", "").orEmpty()

    private fun base64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    /** Proof that the app which finishes a sign-in is the one that started it (PKCE). */
    private fun challenge(context: Context): String {
        val verifier = base64(ByteArray(32).also { SecureRandom().nextBytes(it) })
        prefs(context).edit().putString("verifier", verifier).apply()
        return base64(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))
    }

    /** Google is only offered when the project has it switched on. */
    suspend fun googleEnabled(context: Context): Boolean = runCatching {
        JSONObject(request(context, "GET", "/auth/v1/settings", null, null)).getJSONObject("external").getBoolean("google")
    }.getOrDefault(false)

    fun signInWithGoogle(context: Context) {
        val address = "${url(context)}/auth/v1/authorize?provider=google&redirect_to=${Uri.encode(REDIRECT)}" +
            "&code_challenge=${challenge(context)}&code_challenge_method=s256"
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(address)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    suspend fun signInWithEmail(context: Context, email: String) {
        val body = JSONObject().put("email", email).put("create_user", true)
            .put("code_challenge", challenge(context)).put("code_challenge_method", "s256")
        request(context, "POST", "/auth/v1/otp?redirect_to=${Uri.encode(REDIRECT)}", body.toString(), null)
    }

    /** Called with the address sign-in returns to. */
    suspend fun finishSignIn(context: Context, address: Uri) {
        val code = address.getQueryParameter("code")
            ?: throw IllegalStateException(address.getQueryParameter("error_description") ?: "Sign-in was not completed.")
        val body = JSONObject().put("auth_code", code).put("code_verifier", prefs(context).getString("verifier", ""))
        save(context, JSONObject(request(context, "POST", "/auth/v1/token?grant_type=pkce", body.toString(), null)))
    }

    private fun save(context: Context, session: JSONObject) {
        val user = session.getJSONObject("user")
        prefs(context).edit()
            .putString("access", session.getString("access_token"))
            .putString("refresh", session.getString("refresh_token"))
            .putLong("expires", System.currentTimeMillis() / 1000 + session.getLong("expires_in"))
            .putString("user_id", user.getString("id"))
            .putString("email", user.optString("email"))
            .remove("verifier")
            .apply()
    }

    private suspend fun token(context: Context): String = refreshing.withLock {
        val saved = prefs(context)
        if (System.currentTimeMillis() / 1000 < saved.getLong("expires", 0) - 60) return saved.getString("access", "")!!
        val body = JSONObject().put("refresh_token", saved.getString("refresh", ""))
        val session = JSONObject(request(context, "POST", "/auth/v1/token?grant_type=refresh_token", body.toString(), null))
        save(context, session)
        session.getString("access_token")
    }

    suspend fun push(context: Context, changes: String): String =
        request(context, "POST", "/rest/v1/rpc/push_changes", JSONObject().put("changes", JSONArray(changes)).toString(), token(context))

    suspend fun pull(context: Context, after: Long, limit: Long): String =
        request(context, "GET", "/rest/v1/records?select=$COLUMNS&seq=gt.$after&order=seq.asc&limit=$limit", null, token(context))

    /** The phones a change on another device should ping. */
    suspend fun addDevice(context: Context, pushToken: String) {
        request(
            context, "POST", "/rest/v1/devices?on_conflict=user_id,token", JSONObject().put("token", pushToken).toString(), token(context),
            prefer = "resolution=ignore-duplicates"
        )
    }

    suspend fun removeDevice(context: Context, pushToken: String) {
        request(context, "DELETE", "/rest/v1/devices?token=eq.${Uri.encode(pushToken)}", null, token(context))
    }

    fun signOut(context: Context) {
        prefs(context).edit().remove("access").remove("refresh").remove("expires").remove("user_id").remove("email").apply()
    }

    /** Debug builds only reach this, through DebugCloudReceiver. */
    fun useForTest(context: Context, url: String, key: String, user: String) {
        prefs(context).edit()
            .putString("url", url).putString("key", key).putString("user_id", user)
            .putString("email", "tester@example.test").putString("access", "test").putString("refresh", "test")
            .putLong("expires", System.currentTimeMillis() / 1000 + 86400)
            .apply()
    }

    private suspend fun request(context: Context, method: String, path: String, body: String?, token: String?, prefer: String? = null): String =
        withContext(Dispatchers.IO) {
            val connection = URL(url(context) + path).openConnection() as HttpURLConnection
            try {
                connection.requestMethod = method
                connection.connectTimeout = 10_000
                connection.readTimeout = 30_000
                connection.setRequestProperty("apikey", key(context))
                connection.setRequestProperty("Content-Type", "application/json")
                prefer?.let { connection.setRequestProperty("Prefer", it) }
                token?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
                if (body != null) {
                    connection.doOutput = true
                    connection.outputStream.use { it.write(body.toByteArray()) }
                }
                val ok = connection.responseCode in 200..299
                val text = (if (ok) connection.inputStream else connection.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
                if (!ok) {
                    val error = runCatching { JSONObject(text) }.getOrNull()
                    throw IllegalStateException(
                        listOf("msg", "message", "error_description").firstNotNullOfOrNull { name -> error?.optString(name)?.ifEmpty { null } }
                            ?: "The server answered ${connection.responseCode}."
                    )
                }
                text
            } finally {
                connection.disconnect()
            }
        }
}
