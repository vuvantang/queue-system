#!/usr/bin/env bash
# Tạo keystore ký APK Kiosk (tablet) và in 4 GitHub Secrets.
# Dùng: scripts/android-keystore.sh [out-dir]
# Mật khẩu: biến môi trường KEYSTORE_PASSWORD, hoặc nhập khi được hỏi.
# Alias: KEY_ALIAS (mặc định bamso-kiosk).
set -euo pipefail

OUT_DIR="${1:-.}"
ALIAS="${KEY_ALIAS:-bamso-kiosk}"

if ! command -v keytool >/dev/null 2>&1; then
  echo "Lỗi: không tìm thấy 'keytool'. Cài JDK 17 và thử lại." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
KEYSTORE="$OUT_DIR/bamso-kiosk.jks"

if [ -e "$KEYSTORE" ]; then
  echo "Lỗi: $KEYSTORE đã tồn tại; không ghi đè." >&2
  exit 1
fi

if [ -z "${KEYSTORE_PASSWORD:-}" ]; then
  read -r -s -p "Mật khẩu keystore (>= 6 ký tự): " KEYSTORE_PASSWORD
  echo >&2
  read -r -s -p "Nhập lại mật khẩu: " CONFIRM
  echo >&2
  if [ "$KEYSTORE_PASSWORD" != "$CONFIRM" ]; then
    echo "Lỗi: mật khẩu không khớp." >&2
    exit 1
  fi
fi
if [ "${#KEYSTORE_PASSWORD}" -lt 6 ]; then
  echo "Lỗi: mật khẩu phải có ít nhất 6 ký tự." >&2
  exit 1
fi

keytool -genkeypair -v \
  -keystore "$KEYSTORE" \
  -alias "$ALIAS" \
  -keyalg RSA -keysize 4096 -validity 10950 \
  -dname "CN=Bamso Kiosk" \
  -storepass "$KEYSTORE_PASSWORD" \
  -keypass "$KEYSTORE_PASSWORD" >&2

echo >&2
echo "Đã tạo keystore: $KEYSTORE" >&2
echo "Dán 4 dòng sau vào GitHub > Settings > Secrets and variables > Actions:" >&2
echo >&2
echo "ANDROID_KEYSTORE_BASE64=$(base64 < "$KEYSTORE" | tr -d '\n')"
echo "ANDROID_KEYSTORE_PASSWORD=$KEYSTORE_PASSWORD"
echo "ANDROID_KEY_ALIAS=$ALIAS"
echo "ANDROID_KEY_PASSWORD=$KEYSTORE_PASSWORD"
echo >&2
echo "CẢNH BÁO: hãy giữ bản sao keystore ở nơi an toàn (ví dụ trình quản lý mật khẩu)." >&2
echo "Mất keystore = không thể cập nhật APK đã cài trên tablet. Không commit file này." >&2
