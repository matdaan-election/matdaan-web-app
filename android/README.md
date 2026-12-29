# Matdaan for Android

Matdaan opens the hosted client inside its own activity. On first use, tap **Use private link**, paste the administrator’s invitation, and enter the four-digit key. Sharing the invitation to Matdaan as plain text also works. The app has its own session and offline storage. The overflow menu can reopen a private link or retry the portal. Android Back closes a dialog, returns to Dashboard, then exits.

Slip PNGs and report CSVs use the Android file picker. Printing opens the system print dialog. An explicit share action can open the Android chooser or WhatsApp.

Open this directory in Android Studio with Android SDK 35, JDK 17+ and Gradle 8.9. The release ID is `in.matdaan.client` (minimum Android 7). Build future releases with the owner's Matdaan signing key, increase the version code, and replace `backend/web/downloads/Matdaan.apk`. The production portal serves that file at `/downloads/Matdaan.apk`. Keep the signing key and its password in private owner storage.
