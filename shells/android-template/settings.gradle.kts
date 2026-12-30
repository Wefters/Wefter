pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        // Extra Maven repositories plugins need ("nativeDependencies.android.repositories"), written by
        // `wefter sync`. Replaced on every sync.
        // WEFTER-MAVEN-REPOSITORIES-START
        // WEFTER-MAVEN-REPOSITORIES-END
    }
}

rootProject.name = "wefter-android-template"
include(":app")
