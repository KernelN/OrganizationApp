import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.devtools.ksp")
}

// The same .env.local the web app reads. The publishable key is meant to be public.
val env: Map<String, String> = rootProject.file("../.env.local").takeIf { it.exists() }?.readLines()
    ?.filter { "=" in it && !it.startsWith("#") }
    ?.associate { it.substringBefore("=").trim() to it.substringAfter("=").trim().trim('"') }
    ?: emptyMap()
val supabaseUrl = env["VITE_SUPABASE_URL"].orEmpty().trimEnd('/')
val supabaseKey = env["VITE_SUPABASE_PUBLISHABLE_KEY"].orEmpty()
require(!supabaseKey.startsWith("sb_secret_")) { "That is Supabase's secret key. Use the publishable key." }

// Instant sync, when the Firebase project's file is there. Its values are not secret.
val firebase: Map<*, *>? = file("google-services.json").takeIf { it.exists() }?.let { JsonSlurper().parse(it) as Map<*, *> }
val firebaseProject = firebase?.get("project_info") as Map<*, *>?
val firebaseClient = (firebase?.get("client") as List<*>?)?.filterIsInstance<Map<*, *>>()?.firstOrNull {
    ((it["client_info"] as Map<*, *>)["android_client_info"] as Map<*, *>)["package_name"] == "app.cronograma.mobile"
}
require(firebase == null || firebaseClient != null) { "google-services.json is for another package. Register app.cronograma.mobile in Firebase." }
val firebaseAppId = (firebaseClient?.get("client_info") as Map<*, *>?)?.get("mobilesdk_app_id") ?: ""
val firebaseApiKey = ((firebaseClient?.get("api_key") as List<*>?)?.firstOrNull() as Map<*, *>?)?.get("current_key") ?: ""
val firebaseProjectId = firebaseProject?.get("project_id") ?: ""
val firebaseSender = firebaseProject?.get("project_number") ?: ""

android {
    namespace = "app.cronograma.mobile"
    compileSdk {
        version = release(37) { minorApiLevel = 1 }
    }

    defaultConfig {
        applicationId = "app.cronograma.mobile"
        minSdk = 29
        targetSdk = 37
        versionCode = 2
        versionName = "0.3"
        // -Puitest installs a second copy beside the real one, so tests never touch real data
        if (project.hasProperty("uitest")) applicationIdSuffix = ".uitest"
        buildConfigField("String", "SUPABASE_URL", "\"$supabaseUrl\"")
        buildConfigField("String", "SUPABASE_KEY", "\"$supabaseKey\"")
        buildConfigField("String", "FIREBASE_APP_ID", "\"$firebaseAppId\"")
        buildConfigField("String", "FIREBASE_API_KEY", "\"$firebaseApiKey\"")
        buildConfigField("String", "FIREBASE_PROJECT_ID", "\"$firebaseProjectId\"")
        buildConfigField("String", "FIREBASE_SENDER_ID", "\"$firebaseSender\"")
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    val keystorePropsFile = rootProject.file("keystore.properties")
    if (keystorePropsFile.exists()) {
        val keystoreProps = Properties().apply {
            keystorePropsFile.inputStream().use { load(it) }
        }
        signingConfigs {
            create("release") {
                storeFile = rootProject.file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        getByName("release") {
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled = false
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.12.00")
    implementation(composeBom)
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.fragment:fragment:1.8.6")
    implementation("androidx.glance:glance-appwidget:1.2.0")
    implementation("androidx.room:room-runtime:2.8.5")
    implementation("androidx.room:room-ktx:2.8.5")
    ksp("androidx.room:room-compiler:2.8.5")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    implementation("io.github.dokar3:quickjs-kt-android:1.1.4")
    implementation("com.google.firebase:firebase-messaging:26.0.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.2")
}
