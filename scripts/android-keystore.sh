#!/usr/bin/env bash
# Tạo keystore ký APK Kiosk (tablet) và đặt / in 4 GitHub Secrets.
# Dùng: scripts/android-keystore.sh [--gh] [out-dir]   (mặc định: $HOME/.bamso-keys)
#   --gh  đặt thẳng 4 secret bằng `gh secret set` (giá trị đi qua stdin, không qua
#         file dotenv — ký tự đặc biệt như $ # ' " \ trong mật khẩu giữ nguyên).
#         Không có --gh: in 4 dòng NAME=value để dán tay vào GitHub.
# Mật khẩu: biến môi trường KEYSTORE_PASSWORD, hoặc nhập khi được hỏi.
# Alias: KEY_ALIAS (mặc định bamso-kiosk).
set -euo pipefail

SET_GH=0
if [ "${1:-}" = "--gh" ]; then SET_GH=1; shift; fi
OUT_DIR="${1:-$HOME/.bamso-keys}"
if [ "$SET_GH" = 1 ] && ! command -v gh >/dev/null 2>&1; then
  echo "Lỗi: --gh cần GitHub CLI 'gh' (đã đăng nhập)." >&2
  exit 1
fi
ALIAS="${KEY_ALIAS:-bamso-kiosk}"

if ! command -v keytool >/dev/null 2>&1; then
  echo "Lỗi: không tìm thấy 'keytool'. Cài JDK 17 và thử lại." >&2
  exit 1
fi

if [ ! -d "$OUT_DIR" ]; then
  (umask 077 && mkdir -p "$OUT_DIR")
fi
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
if git -C "$OUT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Lỗi: $OUT_DIR nằm trong một git worktree; chọn thư mục ngoài repo (tránh commit nhầm keystore)." >&2
  exit 1
fi
KEYSTORE="$OUT_DIR/bamso-kiosk.jks"

if [ -e "$KEYSTORE" ]; then
  echo "Lỗi: $KEYSTORE đã tồn tại; không ghi đè." >&2
  exit 1
fi

if [ -z "${KEYSTORE_PASSWORD:-}" ]; then
  # Read from the controlling terminal, not stdin: stdout is usually piped into
  # `gh secret set -f`, and some runners give the script no usable stdin at all.
  # Without a terminal, fail fast instead of waiting forever.
  if ! { : </dev/tty; } 2>/dev/null; then
    echo "Lỗi: không có terminal để nhập mật khẩu. Hãy chạy script trong một cửa sổ Terminal thật" >&2
    echo "      (không qua công cụ không có TTY), hoặc đặt biến môi trường KEYSTORE_PASSWORD." >&2
    exit 1
  fi
  read -r -s -p "Mật khẩu keystore (>= 6 ký tự): " KEYSTORE_PASSWORD </dev/tty
  echo >&2
  read -r -s -p "Nhập lại mật khẩu: " CONFIRM </dev/tty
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

export KEYSTORE_PASSWORD
keytool -genkeypair -v \
  -keystore "$KEYSTORE" \
  -alias "$ALIAS" \
  -keyalg RSA -keysize 4096 -validity 10950 \
  -dname "CN=Bamso Kiosk" \
  -storepass:env KEYSTORE_PASSWORD \
  -keypass:env KEYSTORE_PASSWORD >&2

echo >&2
echo "Đã tạo keystore: $KEYSTORE" >&2
if [ "$SET_GH" = 1 ]; then
  # printf is a shell builtin, so values never appear on a process argv.
  base64 < "$KEYSTORE" | tr -d '\n' | gh secret set ANDROID_KEYSTORE_BASE64
  printf '%s' "$KEYSTORE_PASSWORD" | gh secret set ANDROID_KEYSTORE_PASSWORD
  printf '%s' "$ALIAS" | gh secret set ANDROID_KEY_ALIAS
  printf '%s' "$KEYSTORE_PASSWORD" | gh secret set ANDROID_KEY_PASSWORD
else
  echo "Dán 4 giá trị sau vào GitHub > Settings > Secrets and variables > Actions" >&2
  echo "(đừng dùng 'gh secret set -f': định dạng dotenv làm sai mật khẩu có ký tự đặc biệt;" >&2
  echo " dùng --gh để đặt tự động):" >&2
  echo >&2
  echo "ANDROID_KEYSTORE_BASE64=$(base64 < "$KEYSTORE" | tr -d '\n')"
  echo "ANDROID_KEYSTORE_PASSWORD=$KEYSTORE_PASSWORD"
  echo "ANDROID_KEY_ALIAS=$ALIAS"
  echo "ANDROID_KEY_PASSWORD=$KEYSTORE_PASSWORD"
fi
echo >&2
echo "CẢNH BÁO: hãy giữ bản sao keystore ở nơi an toàn (ví dụ trình quản lý mật khẩu)." >&2
echo "Mất keystore = không thể cập nhật APK đã cài trên tablet. Không commit file này." >&2
