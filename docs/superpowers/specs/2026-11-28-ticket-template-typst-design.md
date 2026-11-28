# Mẫu phiếu in động bằng Typst — thiết kế

## Mục đích
Phiếu in hiện tại là text thuần do Rust ghép tay (`print_ticket` trong `apps/kiosk/src-tauri/src/lib.rs`): không dấu ("SO THU TU"), không logo, căn chỉnh thủ công, muốn đổi phải sửa code và phát hành lại app. Mục tiêu: **admin tự soạn mẫu phiếu bằng code Typst trong trang quản trị, có xem trước**, server render thành ảnh, PC Kiosk in ảnh đó ra máy in nhiệt (USB/driver Windows hoặc máy in mạng).

## Mục tiêu / Không làm / Thất bại
- Mục tiêu: phiếu tiếng Việt có dấu, logo, bố cục tuỳ ý; xem trước giống hệt bản in; đổi mẫu có hiệu lực ngay không cần cập nhật app; hỗ trợ cả máy in Windows (driver) và máy in mạng cổng 9100.
- Không làm: trình soạn kéo-thả/biểu mẫu; mẫu riêng cho từng khu vực/dịch vụ (một mẫu toàn hệ thống); package Typst từ Internet; mã QR (để sau).
- Thất bại nếu: mẫu hỏng làm ngừng in phiếu; mẫu đọc được file trên server (khoá JWT, DB); xem trước khác bản in.

## Ràng buộc
- Triển khai trong LAN, server chạy Docker `node:24-alpine` (musl). Không có Internet bắt buộc.
- Kiosk desktop chạy Windows (production), dev trên macOS. Tablet Android không in (đã thiết kế ở `2026-11-28-tablet-kiosk-design.md`).
- Máy in nhiệt 80mm, 203 dpi → vùng in 72mm ≈ **576 px** rộng.

## Các phương án đã cân nhắc
- **A. Render trên server (đã chọn).** Server Node dùng `@myriaddreamin/typst-ts-node-compiler` (có bản dựng sẵn linux-x64/arm64-musl) → SVG → `@resvg/resvg-js` → PNG 576px. Xem trước và in dùng chung một đường render ⇒ xem trước = bản in; app Kiosk không phình; font chỉ ở server. Nhược: in phụ thuộc server — chấp nhận vì lấy số vốn cần server.
- B. Render trên Kiosk (crate Rust `typst`) + xem trước bằng typst.ts WASM trong trình duyệt: hai bộ render phải đồng bộ phiên bản/font; app +~15MB, trang admin +~20MB. Loại.
- C. Xem trước trên server, in trên Kiosk: gộp nhược điểm của A và B. Loại.

Spike đã chạy (thư mục tạm, không vào repo): render SVG 1–11ms, PNG 2ms khi tắt `loadSystemFonts` (1.2s nếu bật); lỗi cú pháp trả diagnostics có `message`; Typst **không đọc woff2** ⇒ phải đóng gói TTF.

## Thiết kế

### 1. Server — dịch vụ render (`server/src/services/ticket-render.service.ts`)
- Phụ thuộc mới: `@myriaddreamin/typst-ts-node-compiler@0.7.0`, `@resvg/resvg-js` (đều có prebuild musl). Kiểm tra `docker build` chạy được.
- Font: thêm Be Vietnam Pro **TTF** (400/500/600/700/800, giấy phép OFL) vào `server/fonts/`; compiler chỉ nạp thư mục này (không font hệ thống).
- **Sandbox:** compiler tạo với workspace/root là một thư mục rỗng riêng (vd. `server/typst-root/` hoặc thư mục tạm tạo lúc khởi động), không phải `server/`. Template truyền qua `mainFileContent`. Logo được map vào bộ nhớ ảo bằng `mapShadow("/logo.<ext>", bytes)` — mẫu tham chiếu `image("/logo.png")`. Không cho package mạng (không cấu hình registry; `#import "@preview/..."` phải lỗi rõ ràng).
- Dữ liệu vào mẫu qua `sys.inputs.data` (JSON string), mẫu đọc bằng `#let d = json(bytes(sys.inputs.data))`. Các trường:
  `ticket` (vd "003"), `service` (tên dịch vụ), `area` (tên khu vực), `org` (tên đơn vị), `date` ("28/11/2026"), `time` ("10:46"), `waiting` (số), `logo` (đường dẫn ảo, vd `"/logo.jpg"`, hoặc `null` nếu không có logo).
- **Logo** *(quyết định của người viết)*: đọc file theo `settings.logo`, map vào `/logo.<ext gốc>`; mẫu dùng `if d.logo != none { image(d.logo, width: 20mm) }`, không hardcode tên file. Định dạng Typst không đọc được (vd webp nếu phiên bản Typst chưa hỗ trợ) ⇒ `logo = null` và trang admin hiện cảnh báo "Logo dạng .webp không in được, hãy tải PNG/JPG". Không thêm thư viện chuyển đổi ảnh.
- Hàm: `renderTicketPng(template: string, data: TicketData): Promise<Buffer>` và `validateTemplate(template): { ok: true } | { ok: false, errors: {message, line?, column?}[] }` (render thử với dữ liệu mẫu).
- **Worker** *(quyết định của người viết)*: **một** worker `worker_threads` thường trực giữ compiler + font đã nạp (không tạo worker mỗi lần); các yêu cầu xếp hàng tuần tự. Mỗi lần render có **timeout 3 giây**; quá hạn ⇒ `terminate()` worker, tạo lại, trả lỗi. Kích thước mẫu tối đa 50 KB.
- PNG: `Resvg(svg, { fitTo: { mode: 'width', value: 576 }, background: 'white', font: { loadSystemFonts: false } })`, sau đó **server chuyển ảnh sang 1-bit** (đen/trắng; dithering Floyd–Steinberg để logo/ảnh xám không bị bệt) và trả PNG 1-bit 576px. Như vậy ảnh xem trước = ảnh máy in nhận, đúng từng điểm; Kiosk không cần xử lý ảnh, chỉ đóng gói ESC/POS.
- Trang in: mẫu tự đặt `#set page(width: 72mm, height: auto, margin: …)`; server chỉ ép bề rộng ảnh 576px (mẫu khổ khác sẽ bị co giãn theo bề rộng).

### 1b. Đóng gói & Docker *(quyết định của người viết)*
- Mẫu mặc định để thành hằng chuỗi TypeScript (`server/src/templates/ticket-default.ts`) để `tsc` mang theo, không cần copy file `.typ`.
- Font TTF ở `server/fonts/`; đường dẫn tính từ `process.cwd()`/vị trí gói (cùng cách `public/` đang được phục vụ) để chạy được cả `tsx` dev lẫn `dist/`.
- Sửa `server/Dockerfile`: `COPY fonts/ ./fonts/` ở stage production; thư mục root rỗng cho Typst tạo lúc khởi động (`fs.mkdtemp`), không cần trong image.
- Ghim **phiên bản chính xác** cho hai gói native (không dùng `^`), vì build Docker không có lockfile của server.
- Kiểm tra bắt buộc: `docker build` + gọi `/api/ticket-template/preview` trong container trả PNG.

### 2. Server — lưu trữ & API
- Mẫu lưu ở bảng `settings`, key `ticket_template` (chuỗi Typst). Không có key ⇒ dùng **mẫu mặc định** đóng gói (`server/src/templates/ticket-default.typ`) — tái hiện phiếu hiện tại nhưng có dấu và logo.
- `GET  /api/ticket-template` (admin): `{ template, isDefault, fields: [...] }`.
- `PUT  /api/ticket-template` (admin): `{ template }` → validate; lỗi ⇒ 400 `{ errors }` và **không lưu**; hợp lệ ⇒ lưu.
- `DELETE /api/ticket-template` (admin): xoá key ⇒ về mẫu mặc định.
- `POST /api/ticket-template/preview` (admin): `{ template, data? }` → `image/png` hoặc 400 `{ errors }`. `data` thiếu ⇒ dữ liệu mẫu (số "003", dịch vụ đầu tiên, giờ hiện tại).
- `GET  /api/tickets/:id/print.png` (công khai, giới hạn tần suất như tạo vé): render mẫu đang lưu với dữ liệu vé thật. Chỉ vé tạo **trong ngày hôm nay**; vé không tồn tại/cũ ⇒ 404. Lý do công khai: Kiosk không đăng nhập JWT (chỉ dùng API công khai). Dữ liệu trên phiếu vốn đã công khai qua sự kiện `ticket:created`, nên việc đoán ID vé không lộ gì mới.
- **`waiting`** *(quyết định của người viết)*: số vé đang chờ trong khu vực **tính đến vé này** = số vé `waiting` cùng khu vực có `id <= id vé` (khớp ý nghĩa "Đang chờ: N người" của phiếu hiện tại tại thời điểm lấy số), nên in lại vẫn ra cùng con số.
- **Cache** *(quyết định của người viết)*: PNG lưu trong bộ nhớ theo khoá `(ticketId, hash mẫu, hash logo)`, tối đa 200 mục, xoá khi đổi mẫu/logo hoặc reset ngày. Gọi lặp (in lại, dò ID) không render lại; kết hợp worker tuần tự ⇒ không thể làm server quá tải CPU.
- Mẫu đang lưu bị lỗi lúc in (không nên xảy ra vì đã validate khi lưu, nhưng có thể do font/logo đổi) ⇒ render mẫu mặc định và ghi log lỗi.

### 3. Trang quản trị (`server/admin/src`)
- Trang mới "Mẫu phiếu in" (thêm vào điều hướng của `App.tsx`/`Dashboard.tsx` theo cách các mục hiện có).
- Bố cục: trái là ô soạn code (textarea đơn giản font monospace, có số dòng — không thêm thư viện editor nặng), phải là ảnh xem trước khổ 80mm. Dưới ô soạn: danh sách biến có sẵn kèm ví dụ dùng.
- Xem trước: tự gọi `/preview` sau khi ngừng gõ 600ms (debounce) + nút "Xem trước". Lỗi ⇒ hiện danh sách lỗi (thông báo + dòng nếu có) thay vì ảnh, ảnh cũ mờ đi.
- Nút: "Lưu" (bị chặn khi có lỗi), "Khôi phục mẫu mặc định" (hỏi xác nhận, gọi DELETE), "Huỷ thay đổi".
- Chỉ role `admin`.

### 4. Kiosk desktop — in ảnh
- Luồng in (cả vé lấy tại chỗ và vé relay từ tablet): `GET {server}/api/tickets/{id}/print.png` → Rust command mới `print_ticket_image(png: Vec<u8>, ...)` → giải mã PNG 1-bit do server gửi (pixel tối = chấm đen; ảnh rộng hơn 576px thì báo lỗi ⇒ dự phòng) → lệnh ESC/POS: `ESC @`, raster `GS v 0` chia khối tối đa 255 dòng, đẩy giấy, cắt `GS V 66 0`.
- **Phạm vi máy in** *(quyết định của người viết)*: chỉ máy in nhiệt hiểu **ESC/POS** (Xprinter, Epson TM, Rongta… — phần lớn máy in nhiệt bán ở VN). Máy in không hiểu ESC/POS (driver "Generic / Text Only", máy in văn phòng) không được hỗ trợ ở chế độ ảnh ⇒ dùng phiếu text cũ. Không làm in ảnh qua GDI.
- Cài đặt máy in là **theo từng máy** (localStorage của Kiosk đó), áp dụng cho cả vé tại chỗ và vé relay mà máy đó in.
- Hai kiểu máy in (Cài đặt Kiosk, mục mới "Kiểu máy in"):
  - **Máy in Windows (driver):** gửi byte ESC/POS dạng **RAW** qua spooler (`OpenPrinterW`/`StartDocPrinterW` datatype "RAW"/`WritePrinter`) tới máy in đang chọn ở "Máy in vé". Chỉ Windows; macOS/Linux dev dùng `lp -o raw` nếu được, không thì chỉ hỗ trợ máy in mạng.
  - **Máy in mạng:** nhập IP (và cổng, mặc định 9100); mở TCP, gửi byte, đóng. Timeout kết nối 3s.
- **Dự phòng:** lấy PNG lỗi (server lỗi/404/timeout 5s) hoặc gửi ảnh lỗi ⇒ in phiếu text cũ (`print_ticket` hiện có) và ghi log; không bao giờ bỏ phiếu.
- localStorage mới: `kiosk_printer_mode` (`windows` | `network`, mặc định `windows`), `kiosk_printer_host`, `kiosk_printer_port`.
- Tablet: không đổi (không in).

## Để người làm tự quyết
- Cấu trúc file cụ thể trong admin React, giao diện chi tiết (theo Radix/Tailwind sẵn có).
- Mẫu mặc định trông thế nào (miễn tiếng Việt có dấu, có logo nếu có, số to, giống phiếu hiện tại về nội dung).
- Thư viện Rust giải mã PNG (`png`/`image`) và gọi Win32 (`windows`/`windows-sys`).
- Cách hiển thị số dòng của lỗi nếu diagnostics không có range (khi đó chỉ hiện thông báo).
