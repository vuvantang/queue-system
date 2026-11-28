# Kiosk trên tablet Android — thiết kế

## Mục đích
Cho phép đặt máy tính bảng Android làm màn hình cảm ứng lấy số. Tablet **chỉ hiển thị và nhận thao tác**; việc in phiếu và đọc số (chuông + giọng đọc) do một PC chạy Kiosk desktop đảm nhận.

## Mục tiêu / Không làm
- Mục tiêu: người dân chạm chọn dịch vụ trên tablet → phiếu in ra ở máy in nối với PC; tablet hiện số vừa lấy.
- Không làm: in trực tiếp từ tablet (Bluetooth/USB), phát âm thanh trên tablet, cập nhật tự động APK, cửa sổ TV trên tablet.
- Thất bại nếu: tablet lấy số nhưng phiếu in ở PC sai/không in mà người dân không biết số của mình.

## Các phương án đã cân nhắc
- **A. Relay qua server (đã chọn)** — tablet gửi kèm mã PC in khi tạo vé, server phát `ticket:print`, PC đúng mã in. Dùng lại Socket.IO, không mở cổng mới.
- B. Tablet gửi thẳng PC qua LAN — cần HTTP server trên PC, cấu hình IP/firewall, thêm bề mặt tấn công. Loại.
- C. Trang web `/kiosk` trên Chrome — không cần APK nhưng khoá màn hình yếu, bỏ phí phần Android đã dựng. Loại.

## Thiết kế
### Server
- `POST /api/tickets` nhận thêm `print_station` (tuỳ chọn, chuỗi `[A-Za-z0-9_-]{1,32}`; sai định dạng → 400).
- Có `print_station` → sau `ticket:created`, phát thêm `ticket:print` vào `area:<id>` với `{ ticket, print_station, waiting_count }`.
- Không lưu DB (không cần migration).

### Kiosk desktop (PC in)
- Cài đặt mới: **"Mã trạm in"** (mặc định = hostname rút gọn) và checkbox **"In phiếu cho tablet"**.
- Khi bật: nghe `ticket:print`; nếu `print_station` khớp → gọi `printTicketThermal` như vé lấy tại chỗ. Bỏ trùng theo `ticket.id` (khi socket reconnect).
- Đọc số khi `ticket:called`: giữ nguyên.

### Kiosk Android (tablet)
- Rust: lệnh `get_platform` trả `"mobile"`/`"desktop"`; `print_ticket`, `play_ding`, `speak_vietnamese`, `preload_tts`, `open_log_dir`, `list_printers` trên mobile trả lỗi/no-op (cfg(mobile)), bỏ `tauri-plugin-updater`/`process` khỏi build mobile nếu không biên dịch được.
- Frontend: khi mobile → ẩn nhóm cài đặt máy in, TV, tự khởi động, âm thanh, thư mục log; không chạy updater/autostart; không phát âm thanh khi `ticket:called`.
- Cài đặt mới trên tablet: **"In tại trạm"** (nhập mã trạm in). Chưa cấu hình → cảnh báo trong cài đặt; vẫn cho lấy số.
- Sau khi lấy số: hiện overlay số to + "Vui lòng nhận phiếu tại máy in" trong vài giây (đã có overlay kết quả thì tái dùng).
- Giao diện: responsive cho tablet dọc và ngang (lưới dịch vụ đổi số cột, chữ/nút theo `vmin`), giữ phong cách hiện tại.
- Android: màn hình luôn sáng, khoá hướng không cố định, cho phép HTTP cleartext tới server LAN.

## Để người làm tự quyết
- Thời gian hiện overlay, số cột lưới theo breakpoint.
- Cách giữ màn hình sáng (manifest/`FLAG_KEEP_SCREEN_ON`).
