package pl.trainingapp.demo

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Token and unfinished requests stay in app-private storage, encrypted with a
 * device Keystore key; Android backup is disabled. A failed write blocks writes
 * to the server so that a request cannot be sent without its durable ID.
 */
interface AppStorage { fun read(name: String): String?; fun write(name: String, value: String?) }
class SecureVault(context: Context) : AppStorage {
    private val preferences = context.getSharedPreferences("native-vault", Context.MODE_PRIVATE)
    private val alias = "trainingapp-training-native-v1"
    @Synchronized private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }
    @Synchronized override fun read(name: String): String? {
        val stored = preferences.getString(name, null) ?: return null
        val parts = stored.split(":", limit = 2)
        check(parts.size == 2) { "Nie można odczytać lokalnego zapisu. Nie odinstalowuj aplikacji." }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)))
        return cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)).toString(Charsets.UTF_8)
    }
    @Synchronized override fun write(name: String, value: String?) {
        val edit = preferences.edit()
        if (value == null) edit.remove(name) else {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            edit.putString(name, Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" +
                Base64.encodeToString(cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP))
        }
        check(edit.commit()) { "Brak miejsca na lokalny zapis. Zwolnij pamięć i spróbuj ponownie." }
    }
}
