# CI build app desktop + tablet — thiết kế

## Mục đích
Tự động build Kiosk/Counter Windows và Kiosk Android (tablet) trên GitHub Actions: phát hiện lỗi biên dịch sớm (đặc biệt code `cfg(windows)` chưa từng được biên dịch), có bản cài để thử mỗi lần push lên `dev`, và đính APK tablet vào GitHub Release khi gắn tag.

## Mục tiêu / Không làm
- Mục tiêu: `ci.yml` (push `dev` + PR) chạy test và build Windows + Android; `release.yml` (tag `v*`) thêm APK tablet đã ký vào Release.
- APK ký bằng **khoá phát hành riêng** (người dùng chọn) để tablet cập nhật đè được, giữ cài đặt.
- Không làm: macOS/Linux desktop (cần chứng chỉ Apple), Counter cho Android, phát hành lên Google Play, tự cập nhật APK trên tablet.

## Các phương án
- **A (đã chọn):** thêm `ci.yml` + mở rộng `release.yml`. Lỗi Windows lộ ngay khi push; có artifact thử mỗi lần push `dev`.
- B: chỉ sửa `release.yml` — lỗi chỉ lộ khi gắn tag. Loại.

## Thiết kế
### Ký APK
- `apps/kiosk/src-tauri/gen/android/app/build.gradle.kts`: `signingConfigs.release` đọc `key.properties` (đã nằm trong `.gitignore` của gen/android) với `storeFile`, `storePassword`, `keyAlias`, `keyPassword`; `buildTypes.release` dùng config này **chỉ khi** file tồn tại (build local không có khoá vẫn chạy, ra APK chưa ký).
- Script `scripts/android-keystore.sh`: sinh keystore bằng `keytool` (RSA 4096, hiệu lực 30 năm, alias `bamso-kiosk`), in hướng dẫn và chuỗi base64 để dán vào secret. Không commit keystore.
- Secrets (repo hoặc environment): `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Job ghi keystore ra file tạm + `key.properties`, xoá sau build.

### `ci.yml` — push lên `dev` và pull_request
- `concurrency` theo ref, huỷ lần chạy cũ; `permissions: {}`, mỗi job `contents: read`; mọi `uses:` pin theo SHA như `release.yml`.
- Job `test` (ubuntu): `npm ci`; server `npm test` + `npm run build`; kiosk `npm test` + `tsc --noEmit`; admin `tsc --noEmit`; `cargo test` cho kiosk; `docker build server/` (không push).
- Job `windows` (windows-latest): build Kiosk và Counter `npx tauri build --bundles nsis` với `--config` tắt `createUpdaterArtifacts` (CI không cần khoá updater). Upload artifact `kiosk-windows-nsis`, `counter-windows-nsis` (giữ 14 ngày).
- Job `android` (ubuntu): Java 17, Android SDK có sẵn trên runner + NDK `28.2.13676358` (khớp máy dev), Rust targets `i686-linux-android` + `x86_64-linux-android`; `npx tauri android build --apk --target i686 x86_64`.
  - Push `dev`: ký bằng khoá phát hành (nếu secrets thiếu ⇒ lỗi rõ ràng), upload artifact `kiosk-tablet-apk`.
  - PR: không dùng secrets, build APK chưa ký chỉ để kiểm tra biên dịch, không upload.

### `release.yml` — tag `v*`
- Job mới `build-kiosk-android`: như job android ở trên, đặt version theo tag (`tauri.conf.json`, `Cargo.toml`, `package.json` như các job hiện có — Tauri tự suy `versionCode`), bắt buộc secrets, đổi tên APK thành `kiosk-tablet-<version>.apk`.
- Job `release` thêm `needs: build-kiosk-android` và đính APK vào GitHub Release.

## Quyết định của người viết (người dùng có thể sửa)
- **Chỉ build ABI `x86` + `x86_64`** (người dùng chọn: tablet ở trụ sở dùng chip x86). APK này KHÔNG cài được trên tablet ARM; muốn thêm ARM sau chỉ cần thêm `aarch64 armv7` vào `--target`.
- CI Windows không ký updater; chỉ `release.yml` tạo file cập nhật có chữ ký như hiện tại.
- Artifact CI giữ 14 ngày.
- Không thêm Android cho Counter.

## Để người làm tự quyết
- SHA cụ thể của các action mới (`actions/setup-java`, …) — resolve bằng `git ls-remote` như ghi chú đầu `release.yml`.
- Cách cài NDK trên runner (sdkmanager) và cache Gradle/Rust.
