# Tablet Kiosk (Android) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Kiosk chạy trên tablet Android chỉ làm giao diện lấy số; phiếu được in bởi PC Kiosk desktop qua relay Socket.IO của server.

**Architecture:** Tablet gửi `print_station` khi `POST /api/tickets`; server phát `ticket:print` vào `area:<id>`; Kiosk desktop bật "In phiếu cho tablet" và có mã trạm khớp thì in. Cùng một codebase Kiosk, phân nhánh theo lệnh Rust `get_platform`.

**Tech Stack:** Node 24 + Express + Socket.IO (server, test bằng `node:test` qua tsx); Tauri v2 (Rust, vanilla TS + Vite); Android qua `tauri android`.

**Spec:** `docs/superpowers/specs/2026-11-28-tablet-kiosk-design.md`

## Global Constraints

- Mã trạm in: sau khi `trim()` + `toLowerCase()`, khớp `^[a-z0-9_-]{1,32}$`. Server, PC và tablet dùng cùng quy tắc chuẩn hoá.
- UI tiếng Việt. Nhãn cố định: "Mã trạm in", "In phiếu cho tablet", "In tại trạm", "Vui lòng nhận phiếu tại máy in".
- localStorage keys: `kiosk_print_station` (PC: mã của mình), `kiosk_relay_print` (PC: `'true'`/`'false'`, mặc định `'false'`), `kiosk_target_station` (tablet).
- Không đổi DB / không migration. Imports server dùng đuôi `.js` (NodeNext).
- Tablet không phát âm thanh, không in, không chạy updater/autostart, không mở TV.
- Không commit `server/data/*`, `gen/android/app/build/*`.

## Review Focus

1. Socket reconnect hoặc sự kiện lặp → PC chỉ in một lần mỗi `ticket.id` (test trong Task 2).
2. Mã trạm khác hoa/thường hoặc có khoảng trắng ("PC-1 " vs "pc-1") → vẫn khớp (test Task 1 + Task 2).
3. `print_station` sai (quá 32 ký tự, có dấu cách giữa, kiểu số/object) → 400, không tạo vé (test Task 1).
4. PC tắt relay hoặc mã khác → bỏ qua sự kiện (test Task 2).
5. Tablet chưa nhập mã trạm → vé vẫn tạo, không gửi `print_station`, server không phát `ticket:print` (test Task 1: `parsePrintStation(undefined)` → `undefined`; Task 5 kiểm tay).

---

### Task 1: Server — nhận `print_station` và phát `ticket:print`

**Files:**
- Create: `server/src/utils/print-station.ts`
- Create: `server/src/utils/print-station.test.ts`
- Modify: `server/src/routes/tickets.ts:17-30`
- Modify: `server/package.json` (script `"test": "node --import tsx --test src/**/*.test.ts"`)

**Interfaces:**
- Produces: `parsePrintStation(v: unknown): string | undefined | null` — `undefined` khi không gửi (`undefined`/`null`/`''`), `null` khi sai, chuỗi đã chuẩn hoá khi hợp lệ.
- Produces: sự kiện `ticket:print` payload `{ ticket: Ticket, print_station: string, waiting_count: number }`.

- [ ] **Step 1: Viết test**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrintStation } from './print-station.js';

test('absent → undefined', () => {
  for (const v of [undefined, null, '']) assert.equal(parsePrintStation(v), undefined);
});
test('normalizes', () => {
  assert.equal(parsePrintStation('  PC-1 '), 'pc-1');
  assert.equal(parsePrintStation('quay_2'), 'quay_2');
});
test('invalid → null', () => {
  for (const v of ['a b', 'x'.repeat(33), 'máy', 'a/b', 5, {}, []]) assert.equal(parsePrintStation(v), null);
});
```

- [ ] **Step 2:** `cd server && npm test` → FAIL (module not found).
- [ ] **Step 3:** Cài đặt `parsePrintStation`. Trong route: đọc `req.body?.print_station`; `null` → `400 { error: 'Mã trạm in không hợp lệ' }` **trước** `createTicket`; nếu là chuỗi, sau `ticket:created` gọi `broadcast(area, 'ticket:print', { ticket, print_station, waiting_count: ticketService.getQueueStatus(ticket.area_id).waiting_count })`.
- [ ] **Step 4:** `npm test` → PASS; `npm run build` → không lỗi.
- [ ] **Step 5: Commit** `feat(server): relay ticket print to a print station`

### Task 2: Kiosk — logic relay thuần (`print-relay.ts`)

**Files:**
- Create: `apps/kiosk/src/print-relay.ts`
- Create: `apps/kiosk/src/print-relay.test.ts`
- Modify: `apps/kiosk/package.json` (devDependency `tsx`, script `"test": "tsx --test src/*.test.ts"`)

**Interfaces:**
- Produces: `normalizeStation(s: string | null | undefined): string | null` — cùng quy tắc với server; `null` nếu rỗng/sai.
- Produces: `stationFromHostname(h: string): string` — lowercase, thay ký tự ngoài `[a-z0-9_-]` bằng `-`, cắt 32, rỗng → `'kiosk'`.
- Produces: `class RelayFilter { constructor(max = 200); accept(evt: { ticket: { id: number }; print_station: string }, myStation: string | null, enabled: boolean): boolean }` — true đúng một lần cho mỗi `ticket.id` khớp; giữ tối đa `max` id gần nhất.

- [ ] **Step 1: Viết test**

```ts
test('normalizeStation', () => {
  assert.equal(normalizeStation(' PC-1 '), 'pc-1');
  assert.equal(normalizeStation(''), null);
  assert.equal(normalizeStation('a b'), null);
});
test('stationFromHostname', () => {
  assert.equal(stationFromHostname('DESKTOP-AB12.local'), 'desktop-ab12-local');
  assert.equal(stationFromHostname(''), 'kiosk');
  assert.equal(stationFromHostname('x'.repeat(50)).length, 32);
});
test('RelayFilter', () => {
  const f = new RelayFilter();
  const e = { ticket: { id: 7 }, print_station: 'pc-1' };
  assert.equal(f.accept(e, 'pc-1', false), false);
  assert.equal(f.accept(e, 'pc-2', true), false);
  assert.equal(f.accept(e, null, true), false);
  assert.equal(f.accept(e, 'pc-1', true), true);
  assert.equal(f.accept(e, 'pc-1', true), false); // duplicate
  assert.equal(f.accept({ ticket: { id: 8 }, print_station: 'PC-1' }, 'pc-1', true), true);
});
```

- [ ] **Step 2:** `cd apps/kiosk && npm test` → FAIL.
- [ ] **Step 3:** Cài đặt ba export trên.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(kiosk): print relay filter helpers`

### Task 3: Kiosk desktop — trạm in nhận lệnh từ tablet

**Files:**
- Modify: `apps/kiosk/index.html` (nhóm cài đặt mới sau `#settings-auto-print`)
- Modify: `apps/kiosk/src/main.ts` (`openSettings`, save handler, `startKiosk` socket handlers)
- Modify: `apps/kiosk/src/api.ts:90-101`

**Interfaces:**
- Consumes: `normalizeStation`, `stationFromHostname`, `RelayFilter` (Task 2); sự kiện `ticket:print` (Task 1).
- Produces: `createTicket(serviceTypeId: number, printStation?: string)` — chỉ thêm `print_station` vào body khi có.
- Produces: element ids `settings-relay-group`, `settings-print-station` (input text), `settings-relay-print` (checkbox).

- [ ] **Step 1:** Thêm nhóm cài đặt `#settings-relay-group`: input "Mã trạm in" + checkbox "In phiếu cho tablet". `openSettings` điền `kiosk_print_station` (mặc định `stationFromHostname(machineInfo.hostname)` — lưu hostname lấy trong `init` vào biến module) và `kiosk_relay_print`. Lưu: `normalizeStation` → `null` thì báo lỗi "Mã trạm in không hợp lệ" và không đóng cài đặt.
- [ ] **Step 2:** Trong `startKiosk` thêm `socket.on('ticket:print', evt => { if (relayFilter.accept(evt, myStation, relayEnabled)) printTicketThermal(evt.ticket.ticket_number, orgName, evt.waiting_count) })` với giá trị đọc từ localStorage tại thời điểm nhận; log info mỗi lần in.
- [ ] **Step 3:** Kiểm tay: `server npm run dev`, `apps/kiosk npx tauri dev`, bật relay mã `pc-1`; chạy `curl -X POST localhost:3000/api/tickets -H 'content-type: application/json' -d '{"service_type_id":1,"print_station":"PC-1"}'` → Kiosk in (hoặc hộp thoại in fallback) đúng 1 lần; gửi `"pc-2"` → không in.
- [ ] **Step 4:** `npm run build` (kiosk) → không lỗi TS.
- [ ] **Step 5: Commit** `feat(kiosk): print tickets relayed from tablets`

### Task 4: Rust — phân nhánh mobile

**Files:**
- Modify: `apps/kiosk/src-tauri/src/lib.rs`

**Interfaces:**
- Produces: lệnh `get_platform() -> &'static str` trả `"mobile"` dưới `cfg(mobile)`, `"desktop"` còn lại; đăng ký trong `generate_handler!`.
- Produces: trên `cfg(mobile)`, `print_ticket`, `list_printers`, `play_ding`, `speak_vietnamese`, `preload_tts`, `open_log_dir` trả `Err("Không hỗ trợ trên máy tính bảng")` (giữ nguyên chữ ký; theo mẫu `open_tv_window` đã có). Thân desktop giữ nguyên dưới `cfg(desktop)`; helper chỉ desktop dùng thì gắn `#[cfg_attr(mobile, allow(dead_code))]`.

- [ ] **Step 1:** Thêm test `get_platform_desktop` trong `mod tests`: `assert_eq!(get_platform(), "desktop")`.
- [ ] **Step 2:** `cd apps/kiosk/src-tauri && cargo test` → FAIL (chưa có hàm).
- [ ] **Step 3:** Cài đặt như Interfaces. Nếu `rodio` không biên dịch cho Android, chuyển nó vào `[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]` như `tauri-plugin-autostart`.
- [ ] **Step 4:** `cargo test` → PASS; `cd apps/kiosk && npx tauri android build --debug --apk` → build thành công, không warning dead_code mới.
- [ ] **Step 5: Commit** (gộp các thay đổi Android đang dở trong working tree: `Cargo.toml`, `Cargo.lock`, `capabilities/*`, `gen/android` trừ `app/build`, `gen/schemas/*`) `feat(kiosk): build for Android tablets`

### Task 5: Frontend tablet — chế độ chỉ giao diện + responsive

**Files:**
- Create: `apps/kiosk/src/platform.ts`
- Modify: `apps/kiosk/src/main.ts`, `apps/kiosk/index.html`, `apps/kiosk/src/style.css`

**Interfaces:**
- Consumes: lệnh `get_platform` (Task 4); `createTicket(id, printStation?)`, `normalizeStation` (Task 2–3).
- Produces: `isMobile(): Promise<boolean>` (cache kết quả; lỗi invoke → `false`); `<html>` có class `is-mobile` khi mobile.

- [ ] **Step 1:** Trong `init`, sớm nhất sau `initLogger`: `if (await isMobile()) document.documentElement.classList.add('is-mobile')`; bỏ qua `checkForUpdates`, `tryOpenTV`, autostart (`openSettings` + save), `queueAnnouncement` khi mobile.
- [ ] **Step 2:** `index.html`: gắn class `desktop-only` cho các nhóm máy in, auto-print, TV, autostart, âm thanh/TTS, nút mở log, và `#settings-relay-group`; thêm nhóm `mobile-only` "In tại trạm" (`#settings-target-station`, lưu `kiosk_target_station` qua `normalizeStation`, rỗng được phép = không in). CSS: `.is-mobile .desktop-only{display:none}`, `html:not(.is-mobile) .mobile-only{display:none}`.
- [ ] **Step 3:** `handleTakeNumber`: mobile → `createTicket(id, localStorage kiosk_target_station || undefined)`, không gọi `printTicketThermal`; overlay kết quả thêm dòng "Vui lòng nhận phiếu tại máy in" (phần tử `.mobile-only` trong `#ticket-result`).
- [ ] **Step 4:** CSS responsive: lưới dịch vụ 1 cột khi `orientation: portrait` và `max-width: 900px`, 2 cột ngang; chữ nút/số kết quả theo `clamp(..., vmin, ...)`; vùng chạm tối thiểu 64px; không cuộn ngang. Kiểm bằng `npx tauri dev` thu cửa sổ 800×1280 và 1280×800.
- [ ] **Step 5:** `npm run build` + `npm test` → PASS.
- [ ] **Step 6: Commit** `feat(kiosk): tablet UI-only mode`

### Task 6: Android — cấu hình thiết bị và kiểm thử đầu-cuối

**Files:**
- Modify: `apps/kiosk/src-tauri/gen/android/app/src/main/AndroidManifest.xml`
- Modify: `apps/kiosk/src-tauri/gen/android/app/src/main/java/**/MainActivity.kt`
- Modify: `.gitignore` (thêm `apps/*/src-tauri/gen/android/app/build/`, `apps/*/src-tauri/gen/android/.gradle/` nếu chưa có)

- [ ] **Step 1:** Manifest: `android:usesCleartextTraffic="true"` trên `<application>` (server LAN dùng http), bỏ mọi `screenOrientation` cố định. `MainActivity.onCreate`: `window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)`.
- [ ] **Step 2:** `npx tauri android build --debug --apk` → APK ở `gen/android/app/build/outputs/apk/universal/debug/`.
- [ ] **Step 3: Kiểm đầu-cuối** (emulator hoặc tablet thật, cùng LAN): tablet nhập server URL + khu vực, cài đặt "In tại trạm" = mã PC; PC bật "In phiếu cho tablet". Chạm dịch vụ → tablet hiện số + "Vui lòng nhận phiếu tại máy in", PC in đúng số đó một lần, TV cập nhật; cán bộ gọi số → PC đọc số, tablet im lặng. Xoay tablet → giao diện vẫn dùng được.
- [ ] **Step 4: Commit** `chore(kiosk): android manifest for tablet kiosk`
