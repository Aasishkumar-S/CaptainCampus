allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

val fcmTestBuild = providers.gradleProperty("captainCampusFcmTest").orNull == "true"
val newBuildDir: Directory =
    rootProject.layout.buildDirectory
        .dir(if (fcmTestBuild) "../../build/fcm-test" else "../../build")
        .get()
rootProject.layout.buildDirectory.value(newBuildDir)

subprojects {
    val newSubprojectBuildDir: Directory = newBuildDir.dir(project.name)
    project.layout.buildDirectory.value(newSubprojectBuildDir)
}
subprojects {
    project.evaluationDependsOn(":app")
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}
