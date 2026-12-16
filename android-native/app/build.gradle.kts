import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
val serverUrl = providers.gradleProperty("trainingServerUrl").orNull?.trim()?.trimEnd('/')
val serverOrigin = serverUrl?.let(::URI)
require(serverOrigin == null || (serverOrigin.scheme == "https" && serverOrigin.host != null &&
    serverOrigin.userInfo == null && serverOrigin.path.isEmpty() && serverOrigin.query == null && serverOrigin.fragment == null)) {
    "trainingServerUrl must be an HTTPS origin without a path, query, credentials, or fragment"
}
android {
    namespace = "pl.trainingapp.demo"
    compileSdk = 36
    defaultConfig {
        applicationId = "pl.trainingapp.demo"
        minSdk = 26
        targetSdk = 36
        versionCode = 6
        versionName = "0.3.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-dev"
            buildConfigField("String", "TRAINING_SERVER_URL", "\"${serverOrigin?.toASCIIString() ?: "http://10.0.2.2:8090"}\"")
        }
        getByName("release") {
            isMinifyEnabled = false
            buildConfigField("String", "TRAINING_SERVER_URL", "\"${serverOrigin?.toASCIIString() ?: "https://training.example.invalid"}\"")
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_21; targetCompatibility = JavaVersion.VERSION_21 }
    kotlinOptions { jvmTarget = "21" }
    buildFeatures { compose = true; buildConfig = true }
    testOptions {
        unitTests.isIncludeAndroidResources = true
        unitTests.all {
            it.systemProperty("training.screenshots", rootProject.file("../test-results/android-native").absolutePath)
        }
    }
    packaging { resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }
}
dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.10.01")
    implementation(composeBom)
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.core:core-splashscreen:1.2.0")
    implementation("androidx.work:work-runtime-ktx:2.10.1")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
    testImplementation("org.robolectric:robolectric:4.16")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("androidx.work:work-testing:2.10.1")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
