package app.cronograma.mobile

import android.content.Context
import com.dokar.quickjs.QuickJs
import kotlinx.coroutines.Dispatchers

/** Loads the shared JavaScript into a fresh engine. */
suspend fun <T> withEngine(context: Context, block: suspend (QuickJs) -> T): T {
    val script = context.assets.open("engine.js").bufferedReader().use { it.readText() }
    return QuickJs.create(Dispatchers.Default).use { js ->
        js.evaluate<Any?>("$script\n;undefined")
        block(js)
    }
}
