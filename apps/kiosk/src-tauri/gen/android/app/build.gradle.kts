import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

// Signing: environment variables first (CI), then key.properties (local builds).
// Signs only when all four values come from one source; a partial source fails the build.
val signingKeys = listOf("storeFile", "storePassword", "keyAlias", "keyPassword")
val envNames = mapOf(
    "storeFile" to "ANDROID_KEYSTORE_FILE",
    "storePassword" to "ANDROID_KEYSTORE_PASSWORD",
    "keyAlias" to "ANDROID_KEY_ALIAS",
    "keyPassword" to "ANDROID_KEY_PASSWORD"
)
val keyPropsFile = rootProject.file("key.properties")
val keyProperties = Properties().apply {
    if (keyPropsFile.exists()) {
        keyPropsFile.inputStream().use { load(it) }
    }
}
fun resolveSigning(source: String, values: Map<String, String?>, names: Map<String, String>): Map<String, String>? {
    val present = signingKeys.filter { !values[it].isNullOrBlank() }
    if (present.isEmpty()) return null
    val missing = signingKeys.filter { it !in present }
    if (missing.isNotEmpty()) {
        error("Android signing config from $source is incomplete, missing: " + missing.joinToString(", ") { names.getValue(it) })
    }
    return signingKeys.associateWith { values.getValue(it)!! }
}
val releaseSigning: Map<String, String>? =
    resolveSigning("environment", signingKeys.associateWith { System.getenv(envNames.getValue(it)) }, envNames)
        ?: resolveSigning("key.properties", signingKeys.associateWith { keyProperties.getProperty(it) }, signingKeys.associateWith { "$it (key.properties)" })
val releaseStoreFile: File? = releaseSigning?.let {
    val f = File(it.getValue("storeFile"))
    if (f.isAbsolute) f else rootProject.file(it.getValue("storeFile"))
}
val hasReleaseKey = releaseSigning != null

android {
    compileSdk = 36
    namespace = "com.bamso.kiosk"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.bamso.kiosk"
        minSdk = 24
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    signingConfigs {
        if (hasReleaseKey) {
            create("release") {
                storeFile = releaseStoreFile
                storePassword = releaseSigning!!.getValue("storePassword")
                keyAlias = releaseSigning.getValue("keyAlias")
                keyPassword = releaseSigning.getValue("keyPassword")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isMinifyEnabled = true
            if (hasReleaseKey) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
        }
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
    buildFeatures {
        buildConfig = true
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")