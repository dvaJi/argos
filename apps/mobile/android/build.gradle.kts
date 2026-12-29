plugins {
  id("com.android.application") version "8.13.2" apply false
  id("com.android.library") version "8.13.2" apply false
  id("org.jetbrains.kotlin.android") version "2.2.0" apply false
}

// NitroUI generates C++ files whose object paths pass Windows' 260-character limit. The ninja in
// the SDK's CMake 3.22.1 can't open those; the one in 4.1.2 can (with LongPathsEnabled in Windows).
if (System.getProperty("os.name").startsWith("Windows")) {
  subprojects {
    if (path == ":runtime") {
      plugins.withId("com.android.library") {
        extensions.configure<com.android.build.api.variant.LibraryAndroidComponentsExtension> {
          finalizeDsl { it.externalNativeBuild.cmake.version = "4.1.2" }
        }
      }
    }
  }
}
