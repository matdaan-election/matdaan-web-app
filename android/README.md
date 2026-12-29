# Matdaan for Android

Matdaan opens the hosted client inside its own activity. Enter the subscription code from the administrator. The app saves its offline copy while online search remains available. Android Back closes a dialog, returns to Dashboard, then exits.

Slip PNGs and report CSVs use the Android file picker. Printing opens the system print dialog. An explicit share action can open the Android chooser or WhatsApp.

Open this directory in Android Studio with Android SDK 35, JDK 17+ and Gradle 8.9. The release ID is `in.matdaan.client` (minimum Android 7). Build future releases with the owner's Matdaan signing key, increase the version code, and replace `backend/web/downloads/Matdaan.apk`. The production portal serves that file at `/downloads/Matdaan.apk`. Keep the signing key and its password in private owner storage.
