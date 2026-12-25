plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val pilotDefines = providers.gradleProperty("dart-defines").orNull.orEmpty().split(",")
    .filter { it.isNotBlank() }.map { String(java.util.Base64.getDecoder().decode(it), Charsets.UTF_8) }
val pilotBuild = providers.gradleProperty("campusStaging").orNull == "true"
require(pilotBuild == ("CAPTAIN_CAMPUS_ENV=staging" in pilotDefines)) { "Staging requires both build guards." }
if (pilotBuild) {
    fun pilotValue(name: String) = pilotDefines.single { it.startsWith(name + "=") }.substringAfter("=")
    val number = pilotValue("PILOT_PROJECT_NUMBER")
    require(number.matches(Regex("[0-9]{6,20}")) &&
        pilotValue("PILOT_ANDROID_APP_ID").startsWith("1:$number:android:") &&
        pilotValue("PILOT_PROJECT") == "captain-campus-staging" &&
        pilotValue("PILOT_API_BASE") == "https://captain-campus-staging-api.onrender.com/api/v1" &&
        pilotValue("PILOT_DATABASE_URL") == "https://captain-campus-staging-default-rtdb.asia-southeast1.firebasedatabase.app" &&
        pilotDefines.none { it in setOf("CAPTAIN_CAMPUS_EMULATORS=true", "CAPTAIN_CAMPUS_FCM_TEST=true", "CAPTAIN_CAMPUS_ADB_REVERSE=true") }) {
        "Invalid staging build inputs."
    }
}

android {
    if (pilotBuild) {
        flavorDimensions += "environment"
        productFlavors {
            create("staging") {
                dimension = "environment"
                applicationIdSuffix = ".staging"
                resValue("string", "app_name", "Captain Campus Driver Staging")
            }
        }
    }
    namespace = "com.captaincampus.driver"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.captaincampus.driver"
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

    buildTypes {
        release {
            // Release is disabled until dedicated Firebase configuration and signing are approved.

            signingConfig = null
        }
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

androidComponents {
    beforeVariants(selector().withBuildType("release")) { it.enable = false }
    beforeVariants(selector().withBuildType("profile")) { it.enable = false }
}

