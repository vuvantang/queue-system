# CI build app desktop + tablet — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** GitHub Actions build Kiosk/Counter Windows (NSIS) và Kiosk Android APK (x86 + x86_64, ký bằng khoá phát hành) khi push `dev`/PR, và đính APK vào GitHub Release khi gắn tag.

**Architecture:** Gradle đọc `key.properties` (nếu có) để ký bản release. `ci.yml` mới gồm 3 job: `test`, `windows`, `android`. `release.yml` thêm job `build-kiosk-android` và job `release` đính APK.

**Tech Stack:** GitHub Actions (action pin theo SHA), Tauri 2 CLI, Gradle (Kotlin DSL), Android SDK/NDK, Rust, Node 26.

**Spec:** `docs/superpowers/specs/2026-11-28-ci-app-builds-design.md`

## Global Constraints

- Mọi `uses:` pin theo **full commit SHA** kèm comment version (theo ghi chú đầu `release.yml`); dùng lại SHA đã có trong `release.yml` cho checkout/setup-node/rust-toolchain/rust-cache/upload-artifact/download-artifact; action mới (vd `actions/setup-java`) resolve bằng `git ls-remote`.
- `permissions: {}` ở cấp workflow, mỗi job chỉ `contents: read` (job release giữ `contents: write`).
- Node 26; Java 17 (temurin); NDK **`28.2.13676358`**; Rust targets **`i686-linux-android` `x86_64-linux-android`**; lệnh build: `npx tauri android build --apk --target i686 x86_64`.
- Secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Không bao giờ dùng secrets trong job chạy cho `pull_request`.
- CI Windows build với `--config '{"bundle":{"createUpdaterArtifacts":false}}'`, `shell: bash`.
- Artifact CI: `kiosk-windows-nsis`, `counter-windows-nsis`, `kiosk-tablet-apk`, `retention-days: 14`. Release asset: `kiosk-tablet-<version>.apk`.
- Keystore: alias mặc định `bamso-kiosk`, RSA 4096, hiệu lực 10950 ngày. Không commit keystore / `key.properties`.
- Không commit: `.vscode/settings.json`, `.impeccable/`, `PRODUCT.md`, `apps/counter/**`, `gen/android/app/build/`, `.superpowers/`.

## Review Focus

1. PR (kể cả từ fork) ⇒ secrets rỗng ⇒ job android build APK chưa ký, không lỗi, không upload (kiểm ở Task 2 bằng điều kiện `if:` và chạy thử Task 4).
2. Push `dev` khi chưa cấu hình secrets ⇒ job android dừng với thông báo nêu đúng tên secret còn thiếu (Task 2).
3. Keystore/`key.properties` tạm luôn bị xoá kể cả khi build lỗi (`if: always()`) (Task 2, 3).
4. Tag có hậu tố pre-release (`v1.2.0-rc.1`) ⇒ build Android vẫn ra APK (Tauri tự suy versionCode từ phần số) — kiểm ở Task 3 bằng build local với version có hậu tố.
5. Build local không có `key.properties` ⇒ vẫn ra APK (chưa ký), dev không bị chặn (Task 1).

---

### Task 1: Ký APK bằng `key.properties` + script tạo keystore

**Files:**
- Modify: `apps/kiosk/src-tauri/gen/android/app/build.gradle.kts`
- Create: `scripts/android-keystore.sh` (chmod +x)

**Interfaces:**
- Produces: file `apps/kiosk/src-tauri/gen/android/key.properties` (định dạng Java properties) với khoá `storeFile` (đường dẫn tuyệt đối), `storePassword`, `keyAlias`, `keyPassword` — CI (Task 2, 3) ghi file này.
- `scripts/android-keystore.sh [out-dir]` → tạo `bamso-kiosk.jks`, in 4 dòng `NAME=value` để dán vào GitHub Secrets (base64 không xuống dòng) và cảnh báo giữ bản sao keystore an toàn.

- [ ] **Step 1:** Trong `build.gradle.kts`: đọc `rootProject.file("key.properties")` nếu tồn tại; tạo `signingConfigs.create("release")` từ 4 khoá; `buildTypes.getByName("release")` gán `signingConfig` **chỉ khi** file tồn tại.
- [ ] **Step 2:** Viết script: kiểm tra `keytool` có sẵn; hỏi mật khẩu (hoặc nhận qua biến môi trường `KEYSTORE_PASSWORD`), `keytool -genkeypair -v -keystore … -alias bamso-kiosk -keyalg RSA -keysize 4096 -validity 10950 -dname "CN=Bamso Kiosk"`; in `ANDROID_KEYSTORE_BASE64=$(base64 < file | tr -d '\n')` và 3 secret còn lại.
- [ ] **Step 3: Kiểm — không có khoá:** `cd apps/kiosk && npx tauri android build --apk --target x86_64` ⇒ thành công, có file `*-unsigned.apk` (hoặc APK không chữ ký) trong `gen/android/app/build/outputs/apk/`.
- [ ] **Step 4: Kiểm — có khoá:** tạo keystore thử bằng script vào thư mục scratchpad (`KEYSTORE_PASSWORD=test123456`), ghi `key.properties` tạm, build lại ⇒ `$ANDROID_HOME/build-tools/*/apksigner verify --print-certs <apk>` in `CN=Bamso Kiosk`. Xoá `key.properties` và keystore thử.
- [ ] **Step 5: Commit** `build(kiosk): sign Android release APK from key.properties` (gradle + script).

### Task 2: `ci.yml` — test, Windows, Android

**Files:**
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: `key.properties` format (Task 1).

- [ ] **Step 1:** Trigger `push: branches: [dev]` và `pull_request:`; `concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: true }`.
- [ ] **Step 2: Job `test`** (ubuntu-latest): checkout (persist-credentials: false), setup-node 26, `npm ci`; `cd server && npm test && npm run build`; `cd apps/kiosk && npm test && npx tsc --noEmit`; `cd server/admin && npm ci && npx tsc --noEmit` (admin có lockfile riêng); Rust stable + rust-cache (`apps/kiosk/src-tauri`) + cài `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev libasound2-dev` rồi `cargo test` trong `apps/kiosk/src-tauri`; `docker build server/`.
- [ ] **Step 3: Job `windows`** (windows-latest, `defaults.run.shell: bash`): setup-node 26, Rust stable + rust-cache (cả `apps/kiosk/src-tauri` và `apps/counter/src-tauri`), `npm ci`, build Kiosk và Counter với `--bundles nsis` + config tắt updater artifacts; upload 2 artifact (chỉ khi `github.event_name == 'push'`), retention 14.
- [ ] **Step 4: Job `android`** (ubuntu-latest): setup-java 17 temurin; cài NDK bằng `sdkmanager --install "ndk;28.2.13676358"` và export `NDK_HOME`; Rust stable + targets i686/x86_64 + rust-cache; `npm ci`. Bước "Prepare signing" chỉ khi `github.event_name == 'push'`: kiểm 4 secret (thiếu ⇒ `::error::` liệt kê tên + exit 1), giải base64 ra `$RUNNER_TEMP/release.jks`, ghi `key.properties`. Build lệnh trong Global Constraints. Push: upload `kiosk-tablet-apk` (tất cả `*.apk` trong `outputs/apk/`), retention 14. Bước cleanup `if: always()` xoá keystore + `key.properties`.
- [ ] **Step 5: Kiểm cú pháp:** `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:latest -color` (nếu không có Docker/không tải được thì `npx --yes yaml-lint .github/workflows/ci.yml`) ⇒ không lỗi.
- [ ] **Step 6: Commit** `ci: build Windows installers and tablet APK on push/PR`

### Task 3: `release.yml` — APK tablet trong GitHub Release

**Files:**
- Modify: `.github/workflows/release.yml`

- [ ] **Step 1:** Thêm job `build-kiosk-android` (sao các bước android của Task 2, nhưng: trích version từ tag như các job hiện có và cập nhật `apps/kiosk/src-tauri/tauri.conf.json`, `Cargo.toml`, `package.json` y hệt `build-kiosk`; secrets bắt buộc luôn; đổi tên APK đã ký thành `kiosk-tablet-<version>.apk`; upload artifact `kiosk-android`). Thêm ghi chú TODO environment `release` giống 2 job desktop.
- [ ] **Step 2:** Job `release`: `needs: [build-kiosk, build-counter, build-kiosk-android]`, download `kiosk-android`, thêm file APK vào danh sách asset của bước tạo Release (theo cách bước hiện tại gom `KIOSK_EXE`…; tìm `*.apk`, lỗi nếu không có).
- [ ] **Step 3: Kiểm pre-release version:** local đặt tạm `version` trong `apps/kiosk/src-tauri/tauri.conf.json` = `1.2.0-rc.1`, `npx tauri android build --apk --target x86_64` ⇒ build thành công; hoàn nguyên file (không commit).
- [ ] **Step 4:** actionlint như Task 2 ⇒ không lỗi.
- [ ] **Step 5: Commit** `ci(release): attach signed tablet APK to GitHub Release`

### Task 4: Tài liệu + chạy thử thật

**Files:**
- Modify: `README.md` (mục CI/CD: thêm `ci.yml`, APK tablet x86/x86_64, cách tạo keystore và 4 secrets)

- [ ] **Step 1:** Cập nhật README mục CI/CD.
- [ ] **Step 2: Commit** `docs(readme): CI builds and Android signing setup`
- [ ] **Step 3: Chạy thử thật (hỏi người dùng trước khi push):** push nhánh `ci/app-builds` lên origin và mở PR vào `dev` bằng `gh pr create` ⇒ theo dõi `gh run watch` ⇒ 3 job xanh (android ở chế độ không ký). Báo kết quả; job Windows là lần đầu code `cfg(windows)` được biên dịch.
