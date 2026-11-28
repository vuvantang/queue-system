# Bamso - Hệ thống quản lý hàng đợi

Hệ thống quản lý hàng đợi (lấy số - gọi số) tương tự ngân hàng, bệnh viện, cơ quan hành chính. Hỗ trợ nhiều khu vực, nhiều quầy phục vụ, hiển thị TV và thông báo bằng giọng nói tiếng Việt.

## Tổng quan hệ thống

Hệ thống gồm các thành phần chính:

| Thành phần | Mô tả | Công nghệ |
|------------|-------|-----------|
| **Server** | API + WebSocket + Cơ sở dữ liệu + TV Display + Admin Panel + render mẫu phiếu in | Node.js 26, Express, Socket.IO, SQLite, Typst |
| **Kiosk (PC)** | Ứng dụng lấy số trên máy tính; in phiếu, đọc số, có thể làm **trạm in** cho tablet | Tauri v2 (Rust + TypeScript) |
| **Kiosk (tablet)** | Cùng ứng dụng Kiosk build cho Android: chỉ giao diện lấy số, phiếu in ở trạm in PC | Tauri v2 (Android) |
| **Counter** | Ứng dụng cho nhân viên gọi số | Tauri v2 (Rust + TypeScript) |
| **TV Display** | Màn hình hiển thị số thứ tự | Web (HTML/CSS/JS, chạy trên trình duyệt) |

## Sơ đồ thiết bị

```mermaid
flowchart TB
    subgraph LAN["Mạng nội bộ (LAN)"]
        Server["Máy chủ<br/>Docker / Node.js 26<br/>API · Socket.IO · SQLite<br/>Admin · TV · render phiếu Typst"]

        subgraph Quay["Quầy tiếp dân"]
            CounterA["Máy tính A<br/>Counter App"]
            CounterB["Máy tính B<br/>Counter App"]
        end

        subgraph Sanh["Sảnh lấy số"]
            KioskPC["Máy tính Kiosk<br/>Kiosk App (trạm in)"]
            Tablet["Máy tính bảng Android<br/>Kiosk App (chỉ giao diện)"]
            Printer["Máy in nhiệt ESC/POS<br/>USB (driver Windows) hoặc LAN :9100"]
            Speaker["Loa<br/>chuông + giọng đọc tiếng Việt"]
        end

        TV["Tivi hiển thị<br/>trình duyệt /tv hoặc màn hình phụ của Kiosk"]
        Admin["Trình duyệt quản trị<br/>/admin"]
    end

    CounterA <--> Server
    CounterB <--> Server
    KioskPC <--> Server
    Tablet <--> Server
    TV <--> Server
    Admin <--> Server
    KioskPC --> Printer
    KioskPC --> Speaker
```

## Sơ đồ hoạt động

### Lấy số và in phiếu

```mermaid
sequenceDiagram
    autonumber
    actor Dan as Người dân
    participant Tab as Tablet / Kiosk PC
    participant S as Server
    participant PC as Kiosk PC (trạm in)
    participant P as Máy in nhiệt
    participant TV as TV Display

    Dan->>Tab: Chạm chọn dịch vụ
    Tab->>S: POST /api/tickets {service_type_id, print_station?}
    S-->>Tab: Vé "003" (số 3 chữ số, đánh chung theo khu vực)
    S--)TV: ticket:created (room area:id)
    alt Lấy số trên tablet (có print_station)
        S--)PC: ticket:print {ticket, print_station, waiting_count}
        Note over PC: Chỉ trạm có mã khớp in,<br/>mỗi vé in một lần
    else Lấy số trên Kiosk PC
        Note over Tab,PC: Kiosk PC tự in vé của mình
    end
    PC->>S: GET /api/tickets/:id/print.png
    S-->>PC: PNG 1-bit 576 px (render từ mẫu Typst)
    PC->>P: Lệnh ESC/POS ảnh (GS v 0) qua USB hoặc LAN :9100
    opt Không lấy được ảnh / máy in lỗi
        PC->>P: In phiếu chữ thường (dự phòng)
    end
```

### Gọi số

```mermaid
sequenceDiagram
    autonumber
    actor NV as Nhân viên
    participant C as Counter App
    participant S as Server
    participant TV as TV Display
    participant PC as Kiosk PC

    NV->>C: Bấm "Gọi số tiếp"
    C->>S: POST /api/tickets/call-next {counter_id} (JWT)
    S--)TV: ticket:called
    S--)PC: ticket:called
    TV->>TV: Hiện overlay "Mời số 003, đến Quầy 1"
    PC->>PC: Chuông + đọc số bằng giọng tiếng Việt
    NV->>C: Hoàn thành / Bỏ qua / Gọi lại
    C->>S: POST /api/tickets/:id/complete · /skip · /recall
    S--)TV: ticket:completed · ticket:skipped · ticket:recalled
```

### Soạn mẫu phiếu in (Admin)

```mermaid
sequenceDiagram
    actor A as Quản trị viên
    participant UI as Admin (tab Mẫu phiếu in)
    participant S as Server
    participant R as Tiến trình render Typst (sandbox)

    A->>UI: Sửa code Typst
    UI->>S: POST /api/ticket-template/preview (sau 0,6 s ngừng gõ)
    S->>R: Mẫu + dữ liệu mẫu (003, dịch vụ thật, giờ hiện tại)
    R-->>S: PNG 1-bit 576 px hoặc lỗi kèm dòng/cột
    S-->>UI: Ảnh xem trước = đúng ảnh máy in nhận
    A->>UI: Lưu
    UI->>S: PUT /api/ticket-template (render thử, lỗi thì không lưu)
```

## Tính năng chính

### Kiosk (Lấy số)
- Chọn loại dịch vụ (A, B, C, D...)
- In phiếu bằng ảnh render từ mẫu Typst (tiếng Việt có dấu, logo) qua máy in nhiệt ESC/POS: máy in Windows (USB, có driver) hoặc máy in mạng (IP, cổng 9100); tự quay về phiếu chữ thường nếu lỗi
- Hiển thị số người đang chờ
- Tự động phát hiện màn hình phụ để mở TV Display
- Phát âm thanh thông báo khi gọi số (TTS tiếng Việt)
- Tự động khởi động cùng hệ điều hành
- **Trạm in cho tablet**: bật "In phiếu cho tablet" và đặt "Mã trạm in"; PC in các phiếu do tablet cùng khu vực lấy

### Kiosk trên máy tính bảng (Android)
- Chỉ giao diện lấy số, toàn màn hình (ẩn thanh hệ thống, chặn phím Back), luôn sáng màn hình
- Không in, không phát âm thanh; nhập "In tại trạm" để phiếu in ở PC trạm in (cùng khu vực)
- Build: `cd apps/kiosk && npx tauri android build --apk`

### Counter (Gọi số)
- Chế độ đơn dịch vụ: gọi số theo từng loại
- Chế độ đa dịch vụ: quản lý nhiều loại dịch vụ cùng lúc
- Gọi số, gọi lại, hoàn thành, bỏ qua
- Hiển thị danh sách chờ real-time

### TV Display
- Hiển thị số đang phục vụ + quầy tương ứng
- Danh sách số đang chờ
- Overlay thông báo khi gọi số mới (có âm thanh)
- Tự động cập nhật real-time qua Socket.IO

### Admin Panel
- Quản lý khu vực, loại dịch vụ, quầy phục vụ
- Quản lý tài khoản nhân viên
- Cấu hình tên tổ chức, logo
- **Mẫu phiếu in**: soạn code Typst, xem trước tức thì (đúng ảnh máy in nhận), báo lỗi theo dòng, khôi phục mẫu mặc định. Biến có sẵn: `d.ticket`, `d.service`, `d.area`, `d.org`, `d.date`, `d.time`, `d.waiting`, `d.logo`
- Báo cáo thống kê theo ngày, loại dịch vụ, quầy, giờ

## Cài đặt

### Yêu cầu

- **Server**: Node.js 26.13.1+ (LTS, đã gồm bản vá bảo mật 11/2026) hoặc Docker
- **Kiosk / Counter**: Windows 10/11 (tải file cài đặt từ GitHub Releases)
- **TV Display**: Trình duyệt web bất kỳ (Chrome, Edge, Firefox)

### Cách 1: Chạy bằng Docker Compose (khuyên dùng)

Tạo file `docker-compose.yml`:

```yaml
services:
  server:
    image: ghcr.io/vuvantang/queue-system/server:latest
    container_name: bamso-server
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      # Chuỗi ngẫu nhiên >= 32 ký tự, ví dụ: openssl rand -base64 48
      JWT_SECRET: "<thay-bằng-chuỗi-ngẫu-nhiên>"
      # (Tuỳ chọn) múi giờ cho reset số hằng ngày và giờ in trên phiếu; image mặc định Asia/Ho_Chi_Minh
      # TZ: "Asia/Ho_Chi_Minh"
      # (Tuỳ chọn) origin CORS bổ sung, phân tách bằng dấu phẩy
      # ALLOWED_ORIGINS: "https://queue.example.com,http://192.168.1.10:8080"
    volumes:
      - bamso-data:/app/data
      - bamso-uploads:/app/public/uploads

volumes:
  bamso-data:
  bamso-uploads:
```

```bash
# Khởi chạy
docker compose up -d

# Xem logs
docker compose logs -f

# Dừng
docker compose down
```

Truy cập: `http://<địa-chỉ-ip>:3000`

> Container chạy dưới user không phải root (`node`, uid 1000). Nếu dùng bind mount thư mục host thay vì named volume, cần `chown -R 1000:1000` thư mục đó để server ghi được database và file upload.

### Cách 2: Chạy bằng Docker

```bash
# Pull image
docker pull ghcr.io/vuvantang/queue-system/server:latest

# Chạy container
docker run -d \
  --name bamso-server \
  --restart unless-stopped \
  -p 3000:3000 \
  -e JWT_SECRET="$(openssl rand -base64 48)" \
  -v bamso-data:/app/data \
  -v bamso-uploads:/app/public/uploads \
  ghcr.io/vuvantang/queue-system/server:latest
```

Truy cập: `http://<địa-chỉ-ip>:3000`

### Cách 3: Chạy trực tiếp

```bash
# Clone repo
git clone https://github.com/vuvantang/queue-system.git
cd queue-system

# Cài dependencies
npm install

# Build server
cd server
npm run build

# Chạy server (JWT_SECRET: chuỗi ngẫu nhiên >= 32 ký tự)
JWT_SECRET="$(openssl rand -base64 48)" npm start
```

Server chạy tại: `http://localhost:3000`

### Biến môi trường

| Biến | Mô tả |
|------|-------|
| `JWT_SECRET` | Khoá ký JWT, chuỗi ngẫu nhiên **>= 32 ký tự**. Nên đặt cố định khi triển khai. Nếu không đặt, server tự sinh một secret ngẫu nhiên và lưu vào `data/.jwt-secret` (Docker: `/app/data/.jwt-secret`) để dùng lại ở các lần khởi động sau — cần giữ volume `data`. |
| `ALLOWED_ORIGINS` | (Tuỳ chọn) Danh sách origin CORS bổ sung, phân tách bằng dấu phẩy. Mặc định đã cho phép các ứng dụng Tauri (Kiosk, Counter) và chính server. |
| `PORT` | Cổng HTTP (mặc định `3000`). |
| `TZ` | Múi giờ dùng cho reset số hằng ngày và giờ in trên phiếu. Image Docker mặc định `Asia/Ho_Chi_Minh`. |
| `PRINT_RATE_MAX_PER_IP` / `PRINT_RATE_WINDOW_MS` | (Tuỳ chọn) Giới hạn tần suất `GET /api/tickets/:id/print.png` (mặc định 120 lần/phút/IP). |
| `MAX_WAITING_PER_AREA` | (Tuỳ chọn) Số phiếu đang chờ tối đa trong ngày của mỗi khu vực (mặc định `500`). Vượt quá, kiosk báo "Hàng chờ đã đầy". |
| `RELAY_RATE_MAX_PER_STATION` / `RELAY_RATE_WINDOW_MS` | (Tuỳ chọn) Số lệnh in relay tối đa cho mỗi trạm in (mặc định 20 lần/phút/trạm, không phụ thuộc IP). Vượt quá, phiếu vẫn được tạo nhưng không in qua trạm. |
| `PUBLIC_READ_RATE_MAX_PER_IP` / `PUBLIC_READ_RATE_WINDOW_MS` | (Tuỳ chọn) Giới hạn `GET /api/areas/:id/queue` (mặc định 300 lần/phút/IP). |
| `SOCKET_MAX_PER_IP` / `SOCKET_STATUS_BURST` / `SOCKET_STATUS_PER_SEC` | (Tuỳ chọn) Số kết nối Socket.IO tối đa mỗi IP (mặc định 30) và tần suất `request:status` mỗi kết nối (mặc định burst 10, 2 lần/giây; yêu cầu vượt mức được gộp lại và trả sau). |

### Cài đặt Kiosk và Counter

1. Tải file `.exe` từ [GitHub Releases](https://github.com/vuvantang/queue-system/releases)
2. Chạy file cài đặt
3. Mở ứng dụng, nhập địa chỉ server (ví dụ: `http://192.168.1.100:3000`)
4. Đăng nhập bằng tài khoản admin hoặc staff

> Kiosk ghi nhớ server đã cấu hình. Muốn **đổi sang server khác**, operator phải đăng nhập được trên **server hiện tại** (và cả server mới); nếu server cũ không còn, cần xoá dữ liệu ứng dụng Kiosk để cấu hình lại từ đầu. Khi mất kết nối lúc khởi động, Kiosk tự thử kết nối lại thay vì cho đổi server.

### Mở TV Display

Mở trình duyệt web và truy cập:
```
http://<địa-chỉ-server>:3000/tv
```

Chọn khu vực cần hiển thị. Nhấn F11 để xem toàn màn hình.

## Hướng dẫn sử dụng

### 1. Đăng nhập Admin

- Truy cập: `http://<địa-chỉ-server>:3000/admin`
- Không có mật khẩu mặc định cố định: ở **lần khởi động đầu tiên** (database trống), server tạo tài khoản `admin` với **mật khẩu ngẫu nhiên dùng một lần** và in ra log khởi động (`docker compose logs server` / `docker logs bamso-server`, hoặc terminal khi chạy `npm start`)
- **Bắt buộc đổi mật khẩu ở lần đăng nhập đầu tiên**
- Mật khẩu này chỉ được in một lần; nếu mất, xoá database trong volume `data` để khởi tạo lại (mất toàn bộ dữ liệu)

### 2. Cấu hình ban đầu (Admin)

1. **Cài đặt chung**: Đổi tên tổ chức, upload logo
2. **Tạo khu vực**: Ví dụ: "Khu vực dịch vụ công"
3. **Tạo loại dịch vụ**: Ví dụ: "Đăng ký cư trú" (prefix: A), "Đăng ký xe" (prefix: B)
4. **Tạo quầy phục vụ**: Ví dụ: "Quầy 1", "Quầy 2", "Quầy 3"
5. **Tạo tài khoản nhân viên**: Gán role `staff`

### 3. Sử dụng Kiosk (Khách hàng)

1. Khách hàng nhìn màn hình Kiosk
2. Chọn loại dịch vụ cần làm (ví dụ: "Đăng ký xe")
3. Máy in in phiếu với số thứ tự (ví dụ: 003 — số đánh chung cho mọi dịch vụ trong khu vực, reset mỗi ngày)
4. Ngồi chờ đến khi được gọi

### 4. Sử dụng Counter (Nhân viên)

1. Đăng nhập vào Counter app
2. Chọn khu vực và quầy phục vụ
3. Nhấn **"Gọi số tiếp"** để gọi khách hàng kế tiếp
4. Phục vụ xong nhấn **"Hoàn thành"**
5. Khách không đến nhấn **"Bỏ qua"**
6. Cần gọi lại nhấn **"Gọi lại"**

### 5. TV Display

- Tự động cập nhật khi có số mới hoặc gọi số
- Hiển thị thông báo lớn khi gọi: "Mời số 003, đến Quầy 1"
- Có thể tùy chỉnh mẫu thông báo trong admin (cài đặt khu vực)

## API Endpoints

### Public (không cần xác thực)

| Method | Endpoint | Mô tả |
|--------|----------|-------|
| POST | `/api/tickets` | Tạo số mới (Kiosk/tablet; tuỳ chọn `print_station` để chuyển lệnh in tới trạm in) |
| GET | `/api/tickets/:id/print.png` | Ảnh phiếu in (PNG 1-bit 576 px) của vé trong ngày, render từ mẫu Typst |
| GET | `/api/areas` | Danh sách khu vực |
| GET | `/api/areas/:id/queue` | Trạng thái hàng đợi |
| GET | `/api/areas/:id/service-types` | Loại dịch vụ theo khu vực |
| GET | `/api/areas/:id/counters` | Danh sách quầy |
| GET | `/api/settings` | Cài đặt chung |

### Staff (cần JWT token)

| Method | Endpoint | Mô tả |
|--------|----------|-------|
| POST | `/api/tickets/call-next` | Gọi số tiếp theo |
| POST | `/api/tickets/:id/recall` | Gọi lại |
| POST | `/api/tickets/:id/complete` | Hoàn thành |
| POST | `/api/tickets/:id/skip` | Bỏ qua |

### Admin

| Method | Endpoint | Mô tả |
|--------|----------|-------|
| POST/PUT/DELETE | `/api/areas` | Quản lý khu vực |
| POST/PUT/DELETE | `/api/service-types` | Quản lý loại dịch vụ |
| POST/PUT/DELETE | `/api/counters` | Quản lý quầy |
| POST/PUT/DELETE | `/api/users` | Quản lý người dùng |
| PUT | `/api/settings` | Cập nhật cài đặt |
| POST/DELETE | `/api/settings/logo` | Upload / xoá logo |
| GET/PUT/DELETE | `/api/ticket-template` | Xem / lưu (kiểm tra trước khi lưu) / khôi phục mẫu phiếu in |
| POST | `/api/ticket-template/preview` | Xem trước mẫu phiếu (trả PNG hoặc lỗi kèm dòng/cột) |
| GET/POST/PUT/DELETE | `/api/advertisements` | Quảng cáo trên TV |
| GET | `/api/reports/stats` | Báo cáo thống kê |
| POST | `/api/tickets/reset`, `/api/tickets/reset/:areaId` | Reset hàng đợi (tất cả / một khu vực) |

### Socket.IO Events

| Event | Hướng | Mô tả |
|-------|-------|-------|
| `join:area` | Client → Server | Tham gia room khu vực |
| `queue:status` | Server → Client | Trạng thái hàng đợi |
| `ticket:created` | Server → Client | Số mới được tạo |
| `ticket:print` | Server → Client | Lệnh in cho trạm in `{ticket, print_station, waiting_count}` (vé lấy trên tablet) |
| `ticket:called` | Server → Client | Số được gọi |
| `ticket:recalled` | Server → Client | Gọi lại |
| `ticket:completed` | Server → Client | Hoàn thành |
| `ticket:skipped` | Server → Client | Bỏ qua |
| `queue:reset` | Server → Client | Reset hàng đợi |

## Tự động cập nhật (Auto-Update)

Kiosk và Counter hỗ trợ tự động cập nhật khi có phiên bản mới:

1. Khi khởi động, app kiểm tra phiên bản mới từ GitHub Releases
2. Nếu có bản mới, hiện dialog xác nhận
3. Người dùng đồng ý → tải và cài đặt tự động → khởi động lại

## CI/CD

### CI (`.github/workflows/ci.yml`)

Chạy khi push lên nhánh `dev` và khi tạo pull request:

- **`test`** — test + type check Server, Kiosk, Admin; `cargo test` cho Kiosk; build Docker image server.
- **`windows`** — build Kiosk + Counter NSIS installer. Khi push lên `dev` tải lên artifact `kiosk-windows-nsis` và `counter-windows-nsis` (giữ 14 ngày).
- **`android`** — build APK tablet cho Kiosk, chỉ kiến trúc **x86 + x86_64** (APK này không cài được trên tablet ARM).
  - Push lên `dev`: APK được ký và tải lên artifact `kiosk-tablet-apk`.
  - Pull request: chỉ build kiểm tra (không ký), không dùng secrets.
  - Job `android` khi push lên `dev` và job release khi push tag `v*` sẽ **FAIL** cho đến khi đã thêm đủ 4 secret `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` (xem mục thiết lập ký APK bên dưới).
  - APK build từ nhánh `dev` giữ `versionCode` của phiên bản 0.1.0: các APK `dev` cài đè lên nhau được, nhưng không cài đè được lên APK release (cần gỡ app trước).

### Release (tag `v*`)

Pipeline `release.yml` chạy khi push tag `v*`:

```bash
# Tạo phiên bản mới
git tag v1.1.0
git push origin v1.1.0
```

Pipeline sẽ:
1. Build Docker image server → push lên `ghcr.io`
2. Build Kiosk + Counter Windows installer (NSIS)
3. Build APK tablet Kiosk đã ký → đính kèm `kiosk-tablet-<version>.apk` vào release
4. Tạo GitHub Release với file cài đặt + update manifest

### Thiết lập ký APK Android (một lần)

Keystore dùng để ký APK tablet. Chạy một lần trong **cửa sổ Terminal thật** (script cần TTY để hỏi mật khẩu):

```bash
scripts/android-keystore.sh --gh           # khuyên dùng: tạo keystore + đặt thẳng 4 secret bằng gh
scripts/android-keystore.sh                # chỉ in 4 dòng NAME=value để dán tay vào GitHub
scripts/android-keystore.sh --gh <out-dir> # chọn thư mục đích (phải nằm ngoài repo)
```

> Không dùng `gh secret set -f <file>` / `-f <(...)`: định dạng dotenv làm sai mật khẩu có ký tự đặc biệt (`$ # ' " \`), và `<(...)` chạy script ở nền nên không nhập được mật khẩu. `--gh` đưa từng giá trị qua stdin nên giữ nguyên.

Mặc định keystore được tạo trong `~/.bamso-keys/` (quyền 700); script từ chối thư mục nằm trong git worktree. Hãy sao lưu keystore và mật khẩu (ví dụ Keychain/trình quản lý mật khẩu). Script tạo file `bamso-kiosk.jks` (alias `bamso-kiosk`) và đặt (hoặc in ra) 4 **GitHub repository secrets** (Settings → Secrets and variables → Actions):

| Secret | Nội dung |
|--------|----------|
| `ANDROID_KEYSTORE_BASE64` | Keystore mã hóa base64 |
| `ANDROID_KEYSTORE_PASSWORD` | Mật khẩu keystore |
| `ANDROID_KEY_ALIAS` | Alias của key |
| `ANDROID_KEY_PASSWORD` | Mật khẩu của key |

> **Quan trọng:** sao lưu `bamso-kiosk.jks` và mật khẩu ở nơi an toàn. Mất keystore nghĩa là tablet đã cài không thể nhận bản cập nhật qua APK mới; phải gỡ app (mất cài đặt) rồi cài lại.
> Không bao giờ commit keystore hoặc `key.properties` lên repository.

### Build APK ký trên máy local

Tạo file `apps/kiosk/src-tauri/gen/android/key.properties`:

```properties
storeFile=/đường/dẫn/tuyệt/đối/bamso-kiosk.jks
storePassword=...
keyAlias=bamso-kiosk
keyPassword=...
```

Sau đó build:

```bash
cd apps/kiosk
npx tauri android build --apk --target i686 x86_64
```

Nếu không có `key.properties`, APK sẽ không được ký. Gradle cũng đọc các biến môi trường `ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` (ưu tiên hơn `key.properties`; CI dùng cách này). Cấu hình thiếu một giá trị sẽ làm build lỗi.

## Cấu trúc thư mục

```
bamso/
├── server/                     # Backend
│   ├── src/
│   │   ├── index.ts            # Entry point
│   │   ├── db.ts               # Database schema
│   │   ├── socket.ts           # Socket.IO
│   │   ├── routes/             # API endpoints
│   │   ├── services/           # Business logic
│   │   │   └── ticket-render/  # Render mẫu phiếu Typst (tiến trình con, sandbox)
│   │   └── templates/          # Mẫu phiếu mặc định
│   ├── admin/                  # Mã nguồn Admin Panel (React + Radix UI)
│   ├── fonts/                  # Font Be Vietnam Pro (TTF) cho render phiếu
│   ├── public/                 # Static files (TV, Admin đã build)
│   └── Dockerfile
├── apps/
│   ├── kiosk/                  # Ứng dụng lấy số (Windows/macOS + Android tablet)
│   │   ├── src/                # Frontend TypeScript
│   │   └── src-tauri/          # Rust backend (in ESC/POS, TTS), gen/android
│   └── counter/                # Ứng dụng gọi số
│       ├── src/
│       └── src-tauri/
├── docs/                       # Thiết kế & kế hoạch (docs/superpowers)
├── .github/workflows/          # CI/CD
└── package.json                # Monorepo workspace
```

## Ghi chú bảo mật

- **Đổi mật khẩu bị lộ**: commit `704680b` đã vô tình commit file `server/data/bamso.db-wal` (và `bamso.db-shm`), chứa bcrypt hash mật khẩu của các tài khoản trên máy phát triển (`admin`, `nv1`, ...). Hãy đổi mật khẩu các tài khoản này trên mọi server đang dùng chúng, và không dùng lại các mật khẩu đó ở nơi khác. Các file này nay đã được đưa vào `.gitignore`.
- **Xoá khỏi lịch sử git** (chủ repo thực hiện, cần force-push và mọi người phải clone lại):

  ```bash
  # Cài: pip install git-filter-repo  (hoặc brew install git-filter-repo)
  git clone --mirror https://github.com/vuvantang/queue-system.git
  cd queue-system.git
  git filter-repo --invert-paths \
    --path server/data/bamso.db-wal \
    --path server/data/bamso.db-shm \
    --path-glob 'server/public/uploads/logo-1775*.jpg'
  git push --force --mirror
  ```

  Sau đó: yêu cầu GitHub Support xoá cache các commit cũ (nếu repo public), và xoá/clone lại mọi bản clone cũ. Việc xoá lịch sử không thay thế việc đổi mật khẩu.
- **JWT_SECRET**: luôn dùng chuỗi ngẫu nhiên >= 32 ký tự; không commit vào repo hay bake vào image.
- **Khoá ký cập nhật (Tauri updater)**: nên chuyển `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` sang một GitHub Environment có required reviewers và chỉ cho phép tag `v*` (xem ghi chú trong `.github/workflows/release.yml`).

## Công nghệ sử dụng

| Thành phần | Công nghệ |
|------------|-----------|
| Backend | Node.js 26, Express 4, TypeScript 5 |
| Database | SQLite (better-sqlite3), WAL mode |
| Real-time | Socket.IO 4 |
| Desktop Apps | Tauri 2 (Rust + TypeScript + Vite) |
| Frontend | Vanilla TypeScript + HTML/CSS (Kiosk, Counter, TV); React + Radix UI (Admin) |
| Phiếu in | Typst (typst-ts-node-compiler) → resvg → PNG 1-bit → ESC/POS |
| Mobile | Tauri 2 Android (Kiosk tablet) |
| Auth | JWT (24h), bcryptjs |
| Deployment | Docker (Alpine), GitHub Actions |
| Auto-Update | Tauri Plugin Updater + GitHub Releases |

## License

Phần mềm này được phát hành theo giấy phép [GNU General Public License v3.0](LICENSE).

Xem file [LICENSE](LICENSE) để biết chi tiết.
