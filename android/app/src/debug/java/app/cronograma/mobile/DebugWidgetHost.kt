package app.cronograma.mobile

import android.app.Activity
import android.appwidget.AppWidgetHost
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.util.SizeF
import android.widget.LinearLayout

/**
 * Shows the widgets inside the app, so they can be tried and photographed without
 * touching anyone's home screen. Start with `--es show now,day` (`todo` too); the
 * first time, the phone asks whether this app may create widgets. Sizes are in dp.
 */
class DebugWidgetHost : Activity() {
    private lateinit var host: AppWidgetHost

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        host = AppWidgetHost(this, 1)
        host.deleteHost()
        val manager = AppWidgetManager.getInstance(this)
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(40, 160, 40, 40) }
        val density = resources.displayMetrics.density

        for (name in intent.getStringExtra("show").orEmpty().split(",")) {
            val (receiver, width, height) = when (name) {
                "now" -> Triple(NowWidgetReceiver::class.java, 340, 210)
                "small" -> Triple(NowWidgetReceiver::class.java, 200, 130)
                "day" -> Triple(DayWidgetReceiver::class.java, 340, 290)
                "todo" -> Triple(TodoWidgetReceiver::class.java, 340, 220)
                "month" -> Triple(MonthWidgetReceiver::class.java, 340, 380)
                else -> continue
            }
            val id = host.allocateAppWidgetId()
            val options = Bundle().apply {
                putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, width)
                putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, width)
                putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, height)
                putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, height)
                putParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES, arrayListOf(SizeF(width.toFloat(), height.toFloat())))
            }
            if (!manager.bindAppWidgetIdIfAllowed(id, ComponentName(this, receiver), options)) {
                // Android asks the person holding the phone; come back here once allowed
                startActivityForResult(
                    Intent(AppWidgetManager.ACTION_APPWIDGET_BIND)
                        .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                        .putExtra(AppWidgetManager.EXTRA_APPWIDGET_PROVIDER, ComponentName(this, receiver)),
                    1
                )
                return
            }
            val view = host.createView(this, id, manager.getAppWidgetInfo(id))
            column.addView(view, LinearLayout.LayoutParams((width * density).toInt(), (height * density).toInt()).apply { bottomMargin = 30 })
            Log.i("CronoProof", "widget $name id $id")
        }
        setContentView(column)
    }

    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        if (result == RESULT_OK) recreate()
    }

    override fun onStart() {
        super.onStart()
        host.startListening()
    }
}
