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

android {
    namespace = "app.cronograma.mobile"
    compileSdk {
        version = release(37) { minorApiLevel = 1 }
    }

    defaultConfig {
        applicationId = "app.cronograma.mobile"
        minSdk = 29
        targetSdk = 37
        versionCode = 1
        versionName = "0.2"
        // -Puitest installs a second copy beside the real one, so tests never touch real data
        if (project.hasProperty("uitest")) applicationIdSuffix = ".uitest"
        buildConfigField("String", "SUPABASE_URL", "\"$supabaseUrl\"")
        buildConfigField("String", "SUPABASE_KEY", "\"$supabaseKey\"")
    }
    buildFeatures {
        compose = true
        buildConfig = true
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
    implementation("androidx.glance:glance-appwidget:1.2.0")
    implementation("androidx.room:room-runtime:2.8.5")
    implementation("androidx.room:room-ktx:2.8.5")
    ksp("androidx.room:room-compiler:2.8.5")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    implementation("io.github.dokar3:quickjs-kt-android:1.1.4")
}
