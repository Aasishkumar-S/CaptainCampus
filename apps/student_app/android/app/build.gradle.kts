import groovy.json.JsonSlurper
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.X509Certificate
import java.util.Base64

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.google.gms.google-services")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val fcmTestBuild = providers.gradleProperty("captainCampusFcmTest").orNull == "true"
val releaseStore = providers.environmentVariable("CAPTAIN_RELEASE_STORE_FILE")
val releaseStorePassword = providers.environmentVariable("CAPTAIN_RELEASE_STORE_PASSWORD")
val releaseAlias = providers.environmentVariable("CAPTAIN_RELEASE_KEY_ALIAS")
val releaseKeyPassword = providers.environmentVariable("CAPTAIN_RELEASE_KEY_PASSWORD")
val releaseFingerprint = providers.environmentVariable("CAPTAIN_RELEASE_CERT_SHA256")
val dartDefines = providers.gradleProperty("dart-defines").orNull.orEmpty()
    .split(",").filter { it.isNotBlank() }
    .map { String(Base64.getDecoder().decode(it), Charsets.UTF_8) }
if (fcmTestBuild) {
    require("CAPTAIN_CAMPUS_FCM_TEST=true" in dartDefines &&
        dartDefines.none { it == "CAPTAIN_CAMPUS_EMULATORS=true" }) {
        "The FCM test APK requires its dedicated Dart mode."
    }
    val config = JsonSlurper().parse(file("src/debug/google-services.json")) as Map<*, *>
    val project = config["project_info"] as? Map<*, *>
    require(project?.get("project_id") == "captain-campus-fcm-test") {
        "The FCM test APK requires the dedicated Firebase configuration."
    }
}

val releaseSigningReady = listOf(
    releaseStore, releaseStorePassword, releaseAlias, releaseKeyPassword, releaseFingerprint,
).all { !it.orNull.isNullOrBlank() }

val verifyProductionSigning = tasks.register("verifyProductionSigning") {
    doLast {
        require(dartDefines.none {
            it in setOf("CAPTAIN_CAMPUS_EMULATORS=true", "CAPTAIN_CAMPUS_FCM_TEST=true",
                "CAPTAIN_CAMPUS_ADB_REVERSE=true")
        }) { "Production release cannot use a test Dart mode." }
        require(releaseSigningReady) {
            "Production release requires the signing environment and an approved certificate SHA-256."
        }
        val store = file(releaseStore.get())
        val alias = releaseAlias.get()
        require(store.isFile && !store.name.equals("debug.keystore", ignoreCase = true) &&
            !alias.equals("androiddebugkey", ignoreCase = true)) {
            "Production release requires a non-debug signing key."
        }
        val certificate = try {
            val keys = KeyStore.getInstance(store, releaseStorePassword.get().toCharArray())
            require(keys.getKey(alias, releaseKeyPassword.get().toCharArray()) != null)
            keys.getCertificate(alias) as X509Certificate
        } catch (_: Exception) {
            throw GradleException("The configured production signing key could not be read.")
        }
        require(!certificate.subjectX500Principal.name.contains("CN=Android Debug", ignoreCase = true)) {
            "Android debug certificates are forbidden for production."
        }
        val actual = MessageDigest.getInstance("SHA-256").digest(certificate.encoded)
            .joinToString("") { "%02x".format(it) }
        val expected = releaseFingerprint.get().replace(":", "").trim()
        require(expected.matches(Regex("[A-Fa-f0-9]{64}")) && actual.equals(expected, ignoreCase = true)) {
            "The production signing certificate does not match the approved fingerprint."
        }
    }
}

tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    dependsOn(verifyProductionSigning)
}

val pilotBuild = providers.gradleProperty("campusStaging").orNull == "true"
require(pilotBuild == ("CAPTAIN_CAMPUS_ENV=staging" in dartDefines)) { "Staging requires both build guards." }
if (pilotBuild) {
    fun pilotValue(name: String) = dartDefines.single { it.startsWith(name + "=") }.substringAfter("=")
    val number = pilotValue("PILOT_PROJECT_NUMBER")
    require(number.matches(Regex("[0-9]{6,20}")) &&
        pilotValue("PILOT_ANDROID_APP_ID").startsWith("1:$number:android:") &&
        pilotValue("PILOT_PROJECT") == "captain-campus-staging" &&
        pilotValue("PILOT_API_BASE") == "https://captain-campus-staging-api.onrender.com/api/v1" &&
        pilotValue("PILOT_DATABASE_URL") == "https://captain-campus-staging-default-rtdb.asia-southeast1.firebasedatabase.app" &&
        dartDefines.none { it in setOf("CAPTAIN_CAMPUS_EMULATORS=true", "CAPTAIN_CAMPUS_FCM_TEST=true", "CAPTAIN_CAMPUS_ADB_REVERSE=true") }) {
        "Invalid staging build inputs."
    }
    require(!fcmTestBuild)
    // Android's Firebase provider runs before Dart. Validate the variant file first.
    val stagingFile = file("src/stagingDebug/google-services.json")
    require(stagingFile.isFile)
    val registration = JsonSlurper().parse(stagingFile) as Map<*, *>
    val info = registration["project_info"] as Map<*, *>
    val client = (registration["client"] as List<*>).single() as Map<*, *>
    val identity = client["client_info"] as Map<*, *>
    val android = identity["android_client_info"] as Map<*, *>
    val clientKey = (client["api_key"] as List<*>).single() as Map<*, *>
    require(info["project_id"] == pilotValue("PILOT_PROJECT") &&
        info["project_number"] == number && info["firebase_url"] == pilotValue("PILOT_DATABASE_URL") &&
        android["package_name"] == "com.captaincampus.student.staging" &&
        identity["mobilesdk_app_id"] == pilotValue("PILOT_ANDROID_APP_ID") &&
        clientKey["current_key"] == pilotValue("PILOT_CLIENT_KEY")) { "Unexpected staging registration." }
}

android {
    if (pilotBuild) {
        flavorDimensions += "environment"
        productFlavors {
            create("staging") {
                dimension = "environment"
                applicationIdSuffix = ".staging"
                resValue("string", "app_name", "Captain Campus Student Staging")
            }
        }
    }
    namespace = "com.captaincampus.student_app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

   compileOptions {
    isCoreLibraryDesugaringEnabled = true
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.captaincampus.student"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName

    }

    signingConfigs {
        if (releaseSigningReady) {
            create("production") {
                storeFile = file(releaseStore.get())
                storePassword = releaseStorePassword.get()
                keyAlias = releaseAlias.get()
                keyPassword = releaseKeyPassword.get()
            }
        }
    }
    buildTypes {
        debug {
            if (fcmTestBuild) applicationIdSuffix = ".fcmtest"
        }
        release {
            signingConfig = signingConfigs.findByName("production")
        }
    }
}

androidComponents {
    beforeVariants(selector().withBuildType("release")) { variant ->
        if (fcmTestBuild || pilotBuild) variant.enable = false
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
}
