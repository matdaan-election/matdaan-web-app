# Matdaan for Android

A native launcher for the hosted Matdaan client. It opens the client in an Android Custom Tab with a compatible browser, with a browser tab as fallback. The portal handles the subscription, directory, surveys and slip downloads. The launcher requests no device permissions.

Open **Matdaan** after installing. On first use, paste the private client link or share it to Matdaan as text, choose **Use private link**, then enter the four-digit key in the portal. On later visits choose **Open Matdaan**. Use the same default browser to reuse its saved directory. The initial sign-in and download require connectivity.

Open this directory in Android Studio with Android SDK 35, JDK 17+ and Gradle 8.9. Run the app configuration or run `gradle :app:assembleDebug`. The preview uses application ID `in.matdaan.client.preview`. To distribute a production release, build the release variant with the owner's signing key using Android Studio's Generate Signed Bundle or APK action.
