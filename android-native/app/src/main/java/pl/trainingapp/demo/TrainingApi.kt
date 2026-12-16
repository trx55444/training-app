package pl.trainingapp.demo

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.io.ByteArrayOutputStream

class ApiFailure(val status: Int, override val message: String) : Exception(message)
class MobileApiUnavailable : Exception("Serwer kieruje do strony logowania. Dostęp do mobilnego API wymaga dokończenia konfiguracji.")

interface TrainingService {
    suspend fun request(path: String, payload: JSONObject? = null, authenticated: Boolean = true): JSONObject
}
class TrainingApi(private val token: () -> String?) : TrainingService {
    override suspend fun request(path: String, payload: JSONObject?, authenticated: Boolean): JSONObject = withContext(Dispatchers.IO) {
        val connection = ServerPolicy.apiUri(path).toURL().openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15000
            connection.readTimeout = 20000
            connection.useCaches = false
            connection.requestMethod = if (payload == null) "GET" else "POST"
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("User-Agent", "TrainingAppAndroid/${BuildConfig.VERSION_NAME}")
            connection.setRequestProperty("Content-Type", "application/json")
            if (authenticated) token()?.let { value ->
                require(!value.contains('\r') && !value.contains('\n'))
                connection.setRequestProperty("Authorization", "Bearer $value")
            }
            if (payload != null) {
                val bytes = payload.toString().toByteArray(Charsets.UTF_8)
                connection.doOutput = true
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            val status = connection.responseCode
            if (status in 300..399 || connection.contentType?.lowercase()?.contains("application/json") != true) throw MobileApiUnavailable()
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            val bytes = stream?.use { input ->
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    check(output.size() + count <= 16 * 1024 * 1024) { "Odpowiedź serwera jest zbyt duża." }
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            } ?: byteArrayOf()
            val response = JSONObject(bytes.toString(Charsets.UTF_8))
            if (status !in 200..299) throw ApiFailure(status, response.string("detail", "Błąd serwera ($status)."))
            response
        } finally { connection.disconnect() }
    }
}
