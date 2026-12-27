package app.cronograma.mobile

import android.content.Context
import androidx.room.*
import kotlinx.coroutines.flow.Flow
import org.json.JSONArray
import org.json.JSONObject

/** One row per record, the same shape as the cloud's table. */
@Entity(tableName = "records", primaryKeys = ["collection", "id"])
data class Record(val collection: String, val id: String, val data: String)

@Dao
interface Records {
    @Query("SELECT * FROM records WHERE collection = :collection")
    fun all(collection: String): List<Record>

    @Query("SELECT * FROM records WHERE collection = :collection")
    fun observe(collection: String): Flow<List<Record>>

    @Query("SELECT * FROM records WHERE collection = :collection AND id = :id")
    fun get(collection: String, id: String): Record?

    @Upsert
    fun put(record: Record)

    @Query("DELETE FROM records WHERE collection = :collection AND id = :id")
    fun delete(collection: String, id: String)

    @Query("DELETE FROM records WHERE collection = :collection")
    fun clear(collection: String)
}

@Database(entities = [Record::class], version = 1, exportSchema = false)
abstract class Store : RoomDatabase() {
    abstract fun records(): Records

    /** Applies [{collection, id, data}] together; null data deletes, `clear` empties a collection. */
    fun write(changes: JSONArray) = runInTransaction {
        for (i in 0 until changes.length()) {
            val change = changes.getJSONObject(i)
            val collection = change.getString("collection")
            when {
                change.optBoolean("clear") -> records().clear(collection)
                change.isNull("data") -> records().delete(collection, change.getString("id"))
                else -> records().put(Record(collection, change.getString("id"), change.getJSONObject("data").toString()))
            }
        }
    }

    companion object {
        @Volatile private var instance: Store? = null

        fun get(context: Context): Store = instance ?: synchronized(this) {
            instance ?: Room.databaseBuilder(context.applicationContext, Store::class.java, "cronograma.db")
                .build()
                .also { instance = it }
        }
    }
}

fun Record.json() = JSONObject(data)
