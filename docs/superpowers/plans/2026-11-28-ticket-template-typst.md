# Mẫu phiếu in Typst — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin soạn mẫu phiếu bằng Typst (có xem trước) trong trang quản trị; server render PNG 1-bit 576px; Kiosk desktop in ảnh qua ESC/POS (máy in Windows RAW hoặc máy in mạng 9100), dự phòng phiếu text cũ.

**Architecture:** Server (CommonJS/NodeNext TS) có một worker thường trực chạy `@myriaddreamin/typst-ts-node-compiler` → SVG → `@resvg/resvg-js` → RGBA → dither 1-bit → PNG (`pngjs`). API admin quản lý mẫu trong bảng `settings`; endpoint công khai `/api/tickets/:id/print.png` có cache. Kiosk Rust tải PNG từ server, đóng gói ESC/POS `GS v 0`, gửi qua TCP hoặc spooler Windows.

**Tech Stack:** Node 24, Express, worker_threads, typst-ts-node-compiler 0.7.0, resvg-js, pngjs; React 19 + Radix Themes (admin); Rust/Tauri v2 (`png`, `windows-sys` trên Windows).

**Spec:** `docs/superpowers/specs/2026-11-28-ticket-template-typst-design.md`

## Global Constraints

- Ảnh phiếu: rộng **576 px**, 1-bit, dithering Floyd–Steinberg; xem trước = đúng PNG máy in nhận.
- Typst chạy trong thư mục root **rỗng tạo bằng `fs.mkdtemp`**; chỉ nạp font từ `server/fonts/`; không package mạng; resvg `loadSystemFonts: false`.
- Timeout render **3 giây**; mẫu tối đa **50 KB**; worker **một**, tuần tự; quá hạn ⇒ `terminate()` + tạo lại.
- Key settings: `ticket_template`. Dữ liệu mẫu: `sys.inputs.data` (JSON) với trường `ticket, service, area, org, date, time, waiting, logo`.
- `waiting` = số vé `waiting` cùng khu vực có `id <=` id vé.
- Cache PNG theo `(ticketId, hash mẫu, hash logo)`, tối đa **200** mục; xoá khi lưu/xoá mẫu, đổi logo, reset ngày.
- Gói native ghim **phiên bản chính xác**: `@myriaddreamin/typst-ts-node-compiler@0.7.0`, `@resvg/resvg-js@<bản đang có>`, `pngjs@<bản đang có>`.
- Kiosk localStorage: `kiosk_printer_mode` (`windows`|`network`, mặc định `windows`), `kiosk_printer_host`, `kiosk_printer_port` (mặc định 9100). Kết nối mạng timeout 3s; tải PNG timeout 5s.
- Chỉ ESC/POS. Mọi lỗi in ảnh ⇒ in phiếu text cũ (`print_ticket`), ghi log, không mất phiếu.
- UI tiếng Việt. Admin build ra `server/public/admin` (đã commit) ⇒ build lại và commit assets.
- Không commit: `.vscode/settings.json`, `.impeccable/`, `PRODUCT.md`, `apps/counter/**`, `server/data/*`, `gen/android/app/build/`.

## Review Focus

1. Mẫu cố đọc file server (`read("/etc/passwd")`, `read("../data/.jwt-secret")`, `image("/x")`) ⇒ lỗi, không lộ nội dung (test Task 1).
2. Mẫu lặp vô hạn ⇒ lỗi sau ~3s, lần render kế tiếp vẫn chạy (test Task 1).
3. Logo `.webp` hoặc file logo mất ⇒ `logo = null`, vẫn render (test Task 2).
4. Mẫu đã lưu nhưng lỗi lúc in ⇒ dùng mẫu mặc định, vẫn trả PNG (test Task 2).
5. Máy in mạng không tới được ⇒ lỗi trong ≤3s để dự phòng text kịp in (test Task 4).

---

### Task 1: Server — lõi render Typst (worker, font, dither, mẫu mặc định)

**Files:**
- Create: `server/src/services/ticket-render/worker.ts` (chạy trong worker: compiler + resvg + dither)
- Create: `server/src/services/ticket-render/index.ts` (quản lý worker, timeout, hàng đợi)
- Create: `server/src/services/ticket-render/dither.ts`
- Create: `server/src/templates/ticket-default.ts`
- Create: `server/fonts/BeVietnamPro-{Regular,Medium,SemiBold,Bold,ExtraBold}.ttf` + `server/fonts/OFL.txt`
- Test: `server/src/services/ticket-render/render.test.ts`, `server/src/services/ticket-render/dither.test.ts`
- Modify: `server/package.json` (deps ghim chính xác)

**Interfaces:**
- Produces:
  - `type TicketData = { ticket: string; service: string; area: string; org: string; date: string; time: string; waiting: number; logo: string | null }`
  - `type LogoFile = { ext: 'png' | 'jpg' | 'jpeg' | 'gif'; bytes: Buffer }`
  - `type TemplateError = { message: string; line?: number; column?: number }`
  - `type RenderResult = { ok: true; png: Buffer } | { ok: false; errors: TemplateError[] }`
  - `renderTicket(template: string, data: TicketData, logo?: LogoFile): Promise<RenderResult>` — map logo vào `/logo.<ext>` (và đặt `data.logo` tương ứng); mẫu > 50 KB ⇒ `ok:false` không gọi worker.
  - `shutdownRenderer(): Promise<void>` (cho test/tắt server)
  - `toOneBitPng(rgba: Uint8Array, width: number, height: number): Buffer` (Floyd–Steinberg, ngưỡng 128 theo độ sáng, nền trong suốt coi là trắng)
  - `DEFAULT_TICKET_TEMPLATE: string`, `SAMPLE_TICKET_DATA: TicketData`

- [ ] **Step 1:** Tải TTF Be Vietnam Pro (OFL) từ `https://github.com/google/fonts/raw/main/ofl/bevietnampro/` (5 độ đậm + `OFL.txt`) vào `server/fonts/`. Cài deps: `npm i -E @myriaddreamin/typst-ts-node-compiler@0.7.0 @resvg/resvg-js pngjs` và `-D @types/pngjs` trong `server/`.
- [ ] **Step 2: Viết test**

```ts
// dither.test.ts
test('all-white stays white, all-black stays black', ...)        // decode bằng pngjs: mọi pixel 255 / 0
test('50% gray dithers to ~half black pixels', ...)              // tỉ lệ đen 0.4–0.6 trên ảnh 64x64
test('output is 1-bit grayscale PNG', ...)                        // PNG.sync.read(...).depth === 1 hoặc colorType 0 với bitDepth 1

// render.test.ts  (after(() => shutdownRenderer()))
test('default template renders 576px wide PNG', async () => {     // ok:true, width 576, height > 100
test('vietnamese text renders (no error, font loaded)', ...)      // mẫu '#text(font:"Be Vietnam Pro")[Đang chờ]' ok:true
test('syntax error returns message', ...)                         // '#let x = (' ⇒ ok:false, errors[0].message chứa 'unclosed'
test('cannot read server files', ...)                             // '#read("/etc/passwd")' và '#read("../data/.jwt-secret")' ⇒ ok:false
test('no network packages', ...)                                  // '#import "@preview/tiaoma:0.2.0": *' ⇒ ok:false
test('infinite loop times out and renderer recovers', ...)        // '#let f(n) = f(n+1)\n#f(0)' hoặc '#while true {}' ⇒ ok:false trong < 5000ms; render mặc định sau đó ok:true
test('template over 50 KB rejected', ...)                         // 'x'.repeat(51*1024) ⇒ ok:false
test('logo is available at d.logo', ...)                          // mẫu '#image(json(bytes(sys.inputs.data)).logo)' với LogoFile png 1x1 ⇒ ok:true
```

- [ ] **Step 3:** `cd server && npm test` ⇒ FAIL (module chưa có).
- [ ] **Step 4:** Cài đặt. Worker tạo compiler một lần với root = `fs.mkdtempSync(os.tmpdir()/bamso-typst-)`, `fontArgs: [{ fontPaths: [<server>/fonts] }]`; mỗi job: `mapShadow` logo (rồi `unmapShadow`/`resetShadow` sau job), `compile({ mainFileContent, inputs: { data } })` → nếu `hasError` lấy `takeDiagnostics()` thành `TemplateError[]` (dòng/cột nếu `range` có) → `svg` → `Resvg(..., { fitTo: { mode:'width', value:576 }, background:'white', font:{ loadSystemFonts:false } })` → `toOneBitPng`. Đường dẫn `server/fonts` tính từ `__dirname` (`../../../fonts` từ `src/` lẫn `dist/`). Worker file chạy được cả dưới `tsx` (dev/test) và `dist/` (dùng `new Worker(new URL/ path.join(__dirname,'worker.js' | '.ts'))` kèm `execArgv` tsx khi chạy `.ts`). Mẫu mặc định: khổ `width: 72mm, height: auto`, logo nếu có, tên đơn vị, "SỐ THỨ TỰ", số 48pt đậm, tên dịch vụ, ngày giờ, "Đang chờ: N người", "Vui lòng chờ gọi số".
- [ ] **Step 5:** `npm test` ⇒ PASS; `npm run build` sạch.
- [ ] **Step 6: Commit** `feat(server): Typst ticket renderer with sandboxed worker`

### Task 2: Server — API mẫu, print.png, cache, Docker

**Files:**
- Create: `server/src/services/ticket-print.service.ts`
- Create: `server/src/routes/ticket-template.ts`
- Modify: `server/src/routes/tickets.ts` (thêm `GET /:id/print.png`), `server/src/index.ts` (mount `/api/ticket-template`, `shutdownRenderer` khi tắt nếu có hook), `server/src/routes/settings.ts` (gọi `invalidateTicketPrintCache()` sau đổi/xoá logo), `server/src/services/reset.service.ts` (xoá cache khi reset ngày/manual/area)
- Modify: `server/Dockerfile` (`COPY fonts/ ./fonts/` ở stage production)
- Test: `server/src/services/ticket-print.service.test.ts`

**Interfaces:**
- Consumes: `renderTicket`, `DEFAULT_TICKET_TEMPLATE`, `SAMPLE_TICKET_DATA`, `TicketData`, `LogoFile` (Task 1).
- Produces:
  - `getActiveTemplate(): { template: string; isDefault: boolean }`
  - `buildTicketData(ticketId: number): TicketData | null` (null nếu không có vé hoặc vé không tạo hôm nay)
  - `loadLogo(): LogoFile | null` (đọc theo `settings.logo`; định dạng ngoài png/jpg/jpeg/gif hoặc file mất ⇒ null)
  - `getTicketPrintPng(ticketId: number): Promise<Buffer | null>` — cache; mẫu đang lưu lỗi ⇒ render `DEFAULT_TICKET_TEMPLATE` + `console.error`
  - `invalidateTicketPrintCache(): void`
  - HTTP (admin, `authenticate, requireAdmin`): `GET /api/ticket-template` → `{ template, isDefault, fields: string[], logoWarning: string | null }`; `PUT` `{template}` → 200 `{ok:true}` | 400 `{errors}`; `DELETE` → `{ok:true}`; `POST /preview` `{template, data?}` → `image/png` | 400 `{errors}`.
  - HTTP công khai: `GET /api/tickets/:id/print.png` (rate limit = `ticketCreateLimiter`) → `image/png` | 404 `{error:'Không tìm thấy phiếu'}`.
- `logoWarning` khi logo có nhưng không dùng được: `"Logo dạng .webp không in được trên phiếu, hãy tải logo PNG hoặc JPG"` (thay đuôi tương ứng).

- [ ] **Step 1: Viết test** (gọi service với DB thật của test như các test hiện có cho phép; nếu DB hardcode, tách hàm thuần nhận deps như `ticket-create.ts` và test bằng fake):

```ts
test('waiting counts waiting tickets with id <= ticket id in same area', ...)  // vé 1,2,3 waiting, vé 2 ⇒ waiting 2; vé ở khu vực khác không tính
test('ticket from a previous day returns null', ...)
test('webp logo ⇒ logo null and logoWarning set', ...)
test('missing logo file ⇒ logo null', ...)
test('broken saved template falls back to default and still returns PNG', ...)
test('second call is served from cache (renderTicket called once)', ...)
test('invalidate clears cache (renderTicket called again)', ...)
```

- [ ] **Step 2:** `npm test` ⇒ FAIL.
- [ ] **Step 3:** Cài đặt service + routes. `PUT` gọi `renderTicket(template, SAMPLE_TICKET_DATA với org/area thật, loadLogo())`; lỗi ⇒ 400 không lưu; ok ⇒ `INSERT OR REPLACE settings('ticket_template')` + invalidate. `DELETE` xoá key + invalidate. Kiểm tra body: `template` là string ≤ 50 KB.
- [ ] **Step 4:** `npm test` + `npm run build` ⇒ PASS.
- [ ] **Step 5: Kiểm tra Docker:** `docker build -t bamso-server:tpl-test server/` rồi chạy container port khác (vd 3100), đăng nhập admin (mật khẩu một lần trong log, đổi mật khẩu), `curl -X POST .../api/ticket-template/preview` với token ⇒ nhận PNG (`file` báo PNG 576 x N). Dừng container.
- [ ] **Step 6: Commit** `feat(server): ticket template API and print.png endpoint`

### Task 3: Trang quản trị — tab "Mẫu phiếu in"

**Files:**
- Create: `server/admin/src/pages/TicketTemplate.tsx`
- Modify: `server/admin/src/pages/Dashboard.tsx` (thêm `Tabs.Trigger value="ticket-template"` "Mẫu phiếu in" + `Tabs.Content`), `server/admin/src/api.ts`
- Modify (build): `server/public/admin/**`

**Interfaces:**
- Consumes: HTTP Task 2.
- Produces (`api.ts`): `getTicketTemplate(): Promise<{template:string;isDefault:boolean;fields:string[];logoWarning:string|null}>`, `saveTicketTemplate(template:string): Promise<void>` (ném `TemplateErrorsError` có `.errors` khi 400 có `errors`), `resetTicketTemplate(): Promise<void>`, `previewTicketTemplate(template:string): Promise<{ ok:true; url:string } | { ok:false; errors: {message:string;line?:number;column?:number}[] }>` (url = `URL.createObjectURL(blob)`; thu hồi url cũ).

- [ ] **Step 1:** Cài đặt UI: hai cột (xếp dọc khi hẹp); trái textarea monospace có cột số dòng đồng bộ cuộn, `spellCheck={false}`; phải ảnh xem trước (hiển thị 1:1 hoặc co theo khung, nền giấy trắng, viền). Debounce 600ms tự xem trước khi gõ + nút "Xem trước". Lỗi ⇒ hộp lỗi liệt kê `Dòng N: message` (không có dòng thì chỉ message), ảnh cũ `opacity: 0.4`. Nút "Lưu" (disabled khi đang có lỗi hoặc chưa đổi), "Huỷ thay đổi", "Khôi phục mẫu mặc định" (confirm). Hiện `logoWarning` nếu có. Danh sách biến: `d.ticket`, `d.service`, `d.area`, `d.org`, `d.date`, `d.time`, `d.waiting`, `d.logo` kèm dòng mở đầu mẫu `#let d = json(bytes(sys.inputs.data))`.
- [ ] **Step 2:** `cd server/admin && npx tsc --noEmit && npm run build` ⇒ sạch, assets mới ở `server/public/admin`.
- [ ] **Step 3: Kiểm tay:** `server npm run dev`, mở `http://localhost:3000/admin`, tab "Mẫu phiếu in": sửa số cỡ chữ ⇒ ảnh cập nhật; gõ `#let x = (` ⇒ hiện lỗi, Lưu bị khoá; Lưu mẫu hợp lệ ⇒ tải lại trang vẫn còn; Khôi phục ⇒ về mặc định. (Nếu không mở được trình duyệt, kiểm bằng `curl` các endpoint và ghi rõ trong báo cáo.)
- [ ] **Step 4: Commit** `feat(admin): ticket template editor with live preview` (gồm `server/public/admin`)

### Task 4: Kiosk Rust — ESC/POS raster + gửi máy in

**Files:**
- Create: `apps/kiosk/src-tauri/src/escpos.rs`
- Modify: `apps/kiosk/src-tauri/src/lib.rs` (command mới, đăng ký handler, cfg mobile stub), `apps/kiosk/src-tauri/Cargo.toml` (desktop-only: `png`; `[target.'cfg(windows)'.dependencies] windows-sys` với features `Win32_Graphics_Printing`, `Win32_Foundation`), `apps/kiosk/src-tauri/build.rs` + `capabilities/default.json` (thêm `print_ticket_from_server` / `allow-print-ticket-from-server`)

**Interfaces:**
- Produces:
  - `pub fn png_to_escpos(png: &[u8]) -> Result<Vec<u8>, String>` — giải mã PNG (1-bit hoặc 8-bit gray/RGBA: pixel tối < 128 ⇒ đen), rộng > 576 ⇒ Err; byte ra: `ESC @` (1B 40) + các khối `GS v 0` (1D 76 30 00 xL xH yL yH + data, `x` = ceil(w/8) byte, mỗi khối ≤ 255 dòng) + `ESC d 4` (1B 64 04) + `GS V 66 0` (1D 56 42 00).
  - `pub fn send_network(host: &str, port: u16, data: &[u8]) -> Result<(), String>` — `TcpStream::connect_timeout` 3s, write timeout 5s.
  - `#[cfg(windows)] pub fn send_windows_raw(printer: &str, data: &[u8]) -> Result<(), String>` — `OpenPrinterW` / `StartDocPrinterW` (DOC_INFO_1, datatype `"RAW"`) / `StartPagePrinter` / `WritePrinter` / `EndPagePrinter` / `EndDocPrinter` / `ClosePrinter`. Non-Windows desktop: `lp -d <printer> -o raw` qua file tạm (best-effort).
  - Tauri command (desktop): `async fn print_ticket_from_server(server_url: String, ticket_id: u64, mode: String, printer_name: Option<String>, host: Option<String>, port: Option<u16>) -> Result<(), String>` — `validate_http_url(server_url)`, GET `{server}/api/tickets/{id}/print.png` timeout 5s (reqwest blocking trong `spawn_blocking`), `png_to_escpos`, gửi theo `mode` (`"network"` cần `host` hợp lệ: IPv4/hostname, không chứa ký tự điều khiển; `"windows"` dùng `printer_name`, `validate_printer_name`). Mobile: stub trả `MOBILE_UNSUPPORTED`.

- [ ] **Step 1: Viết test** (`escpos.rs` `#[cfg(test)]`, tạo PNG trong test bằng crate `png`):

```rust
#[test] fn header_and_footer_bytes() // bắt đầu 1B 40, kết thúc 1B 64 04 1D 56 42 00
#[test] fn raster_dimensions()       // ảnh 16x3 ⇒ chứa 1D 76 30 00 02 00 03 00
#[test] fn black_pixel_sets_msb()    // pixel (0,0) đen, còn lại trắng ⇒ byte data đầu = 0x80
#[test] fn splits_into_255_row_blocks() // ảnh 8x300 ⇒ hai header GS v 0 (255 và 45 dòng)
#[test] fn rejects_wider_than_576()  // 600x1 ⇒ Err
#[test] fn network_unreachable_fails_fast() // send_network("127.0.0.1", <cổng đóng>, ..) ⇒ Err trong < 3500ms
#[test] fn network_sends_bytes()     // TcpListener cục bộ nhận đúng byte
```

- [ ] **Step 2:** `cargo test` ⇒ FAIL.
- [ ] **Step 3:** Cài đặt + đăng ký command (ACL như `get_platform` ở lần trước: `build.rs` AppManifest + `default.json`).
- [ ] **Step 4:** `cargo test` + `cargo check` (không warning) ⇒ PASS; `npx tauri android build --debug --apk --target aarch64` ⇒ thành công, không warning.
- [ ] **Step 5: Commit** `feat(kiosk): ESC/POS image printing (network + Windows RAW)`

### Task 5: Kiosk frontend — in bằng ảnh, cài đặt kiểu máy in, dự phòng

**Files:**
- Modify: `apps/kiosk/src/print.ts`, `apps/kiosk/src/main.ts` (2 chỗ gọi `printTicketThermal`: vé tại chỗ ~dòng 822 và relay ~dòng 391; openSettings/save), `apps/kiosk/index.html` (nhóm cài đặt `desktop-only`), `apps/kiosk/src/style.css` (nếu cần)

**Interfaces:**
- Consumes: command `print_ticket_from_server` (Task 4); `printTicketThermal(ticketNumber, orgName, waitingCount)` hiện có.
- Produces: `printTicket(opts: { ticketId: number; ticketNumber: string; orgName: string; waitingCount: number; serverUrl: string }): Promise<'image' | 'text'>` trong `print.ts` — đọc `kiosk_printer_mode/host/port/printer_name` từ localStorage, gọi command; lỗi ⇒ `log.warn` + `printTicketThermal(...)`, trả `'text'`.
- Element ids: `settings-printer-mode` (select: `windows` "Máy in Windows (USB, có driver)", `network` "Máy in mạng"), `settings-printer-host`, `settings-printer-port`. Khi `network`: hiện host/port, ẩn select máy in Windows; khi `windows`: ngược lại.

- [ ] **Step 1:** Cài đặt; lưu: `network` cần host không rỗng (lỗi "Nhập địa chỉ IP máy in"), port 1–65535 (mặc định 9100). Thay cả hai chỗ gọi bằng `printTicket` (vé tại chỗ dùng `ticket.id`, relay dùng `evt.ticket.id`).
- [ ] **Step 2:** `npx tsc --noEmit`, `npm run build`, `npm test` ⇒ PASS.
- [ ] **Step 3: Commit** `feat(kiosk): print Typst ticket image with text fallback`

### Task 6: Kiểm thử đầu-cuối

- [ ] **Step 1:** Build lại image Docker và chạy stack test (compose trong scratchpad như lần trước, port 3000). Admin: lưu một mẫu tuỳ chỉnh (vd thêm dòng "THỬ NGHIỆM").
- [ ] **Step 2:** Chạy listener cổng 9100 lưu byte nhận được (script scratchpad). Kiosk desktop (`npx tauri dev`): chế độ "Máy in mạng" `127.0.0.1:9100`, bật relay `pc-1`.
- [ ] **Step 3:** Tablet emulator (khu vực 1, trạm `pc-1`) lấy số ⇒ listener nhận byte bắt đầu `1B 40 1D 76 30 00 48 00` (576/8 = 72 = 0x48). Giải mã raster thành PNG bằng script và so khớp từng pixel với `GET /api/tickets/:id/print.png`.
- [ ] **Step 4:** Tắt listener rồi lấy số ⇒ Kiosk dự phòng in text (`print_ticket` trong log) trong ≤ 3s.
- [ ] **Step 5:** Ghi kết quả vào báo cáo; không commit file scratchpad.
