#!/usr/bin/env bash
# בניית אפליקציית האנדרואיד (Git Bash ב-Windows), בלי Gradle.
# JAVA_HOME = JDK 17 · ANDROID_HOME = ה-SDK · KEY_DIR = תיקיית מפתח החתימה (מחוץ לגיט!) · OUT = קובץ ה-APK
# בכל גרסה חדשה מעלים את versionCode ב-AndroidManifest.xml וחותמים באותו מפתח, אחרת העדכון לא יותקן.
set -euo pipefail
cd "$(dirname "$0")"
: "${JAVA_HOME:?}" "${ANDROID_HOME:?}" "${KEY_DIR:?}" "${OUT:?}"
BT="$ANDROID_HOME/build-tools/36.1.0"; JAR="$ANDROID_HOME/platforms/android-36.1/android.jar"; J="$JAVA_HOME/bin"
W=$(cygpath -m "$(mktemp -d)"); trap 'rm -rf "$W"' EXIT
"$BT/aapt2" compile --dir res -o "$W/res.zip"
"$BT/aapt2" link -o "$W/base.apk" -I "$JAR" --manifest AndroidManifest.xml --java "$W/gen" "$W/res.zip"
"$J/javac" -encoding UTF-8 -source 8 -target 8 -Xlint:-options -bootclasspath "$JAR;$BT/core-lambda-stubs.jar" -classpath "$JAR" -d "$W/cls" java/app/karlin/orders/*.java
"$J/jar" cf "$W/cls.jar" -C "$W/cls" .
"$J/java" -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 24 --lib "$JAR" --output "$W" "$W/cls.jar"
(cd "$W" && "$J/jar" uf0 base.apk classes.dex)
"$BT/zipalign" -f 4 "$W/base.apk" "$W/aligned.apk"
if [ ! -f "$KEY_DIR/app.keystore" ]; then
  mkdir -p "$KEY_DIR"; head -c 24 /dev/urandom | base64 | tr -d '/+=\n' > "$KEY_DIR/key-password.txt"
  "$J/keytool" -genkeypair -keystore "$KEY_DIR/app.keystore" -storetype PKCS12 -alias app -keyalg RSA -keysize 3072 -validity 10950 -dname "CN=Orders App" -storepass:file "$KEY_DIR/key-password.txt"
fi
"$J/java" -jar "$BT/lib/apksigner.jar" sign --ks "$KEY_DIR/app.keystore" --ks-pass "file:$KEY_DIR/key-password.txt" --out "$OUT" "$W/aligned.apk"
rm -f "$OUT.idsig"
"$J/java" -jar "$BT/lib/apksigner.jar" verify --verbose --print-certs "$OUT" | grep -E "^Verif|v[123] scheme|SHA-256 digest"
"$BT/aapt2" dump badging "$OUT" | grep -E "^package|sdkVersion|targetSdk|permission|application-label:|launchable"
