#[cfg(desktop)]
mod escpos;

use serde::Serialize;
use tauri::Manager;
#[cfg(desktop)]
use tauri::Emitter;
#[cfg(desktop)]
use std::io::Cursor;
#[cfg(desktop)]
use std::sync::OnceLock;
use std::path::PathBuf;
use log::{info, warn};
#[cfg(desktop)]
use log::{debug, error};
use tauri_plugin_log::{Target, TargetKind, TimezoneStrategy, RotationStrategy};

#[derive(Serialize)]
struct MonitorInfo {
    name: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    is_primary: bool,
}

#[tauri::command]
fn list_monitors(app: tauri::AppHandle) -> Vec<MonitorInfo> {
    let mut monitors = Vec::new();

    if let Some(windows) = app.webview_windows().values().next() {
        if let Ok(available) = windows.available_monitors() {
            let primary = windows.primary_monitor().ok().flatten();
            let primary_pos = primary.as_ref().map(|p| p.position().clone());

            for monitor in available {
                let pos = monitor.position();
                let size = monitor.size();
                let is_primary = primary_pos
                    .as_ref()
                    .map(|pp| pp.x == pos.x && pp.y == pos.y)
                    .unwrap_or(false);

                monitors.push(MonitorInfo {
                    name: monitor.name().cloned().unwrap_or_default(),
                    x: pos.x,
                    y: pos.y,
                    width: size.width,
                    height: size.height,
                    is_primary,
                });
            }
        }
    }

    info!("list_monitors: found {} monitors", monitors.len());
    monitors
}

// Tablets (mobile) are UI-only: printing and sound are done by a desktop PC.
#[cfg(mobile)]
const MOBILE_UNSUPPORTED: &str = "Không hỗ trợ trên máy tính bảng";

#[tauri::command]
fn get_platform() -> &'static str {
    if cfg!(mobile) { "mobile" } else { "desktop" }
}

// ─── Printer listing (cross-platform) ───

#[derive(Serialize)]
#[cfg_attr(mobile, allow(dead_code))]
struct PrinterList {
    printers: Vec<String>,
    default_printer: Option<String>,
}

#[cfg(all(desktop, unix))]
fn list_printers_sync() -> Result<PrinterList, String> {
    let output = std::process::Command::new("lpstat")
        .args(["-p", "-d"])
        .output()
        .map_err(|e| format!("Failed to run lpstat: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut printers = Vec::new();
    let mut default_printer = None;

    for line in stdout.lines() {
        if line.starts_with("printer ") {
            if let Some(name) = line.strip_prefix("printer ") {
                if let Some(name) = name.split_whitespace().next() {
                    printers.push(name.to_string());
                }
            }
        }
        if line.starts_with("system default destination:") {
            default_printer = line.split(':').nth(1).map(|s| s.trim().to_string());
        }
    }

    info!("list_printers: found {} printers, default={:?}", printers.len(), default_printer);
    Ok(PrinterList { printers, default_printer })
}

#[cfg(all(desktop, windows))]
fn list_printers_sync() -> Result<PrinterList, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let output = std::process::Command::new("powershell")
        // Fixed script text; no caller-controlled input reaches PowerShell here.
        .args(["-NoProfile", "-NonInteractive", "-Command", "Get-Printer | Select-Object -Property Name,Default | ConvertTo-Json"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed to run Get-Printer: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut printers = Vec::new();
    let mut default_printer = None;

    // Parse JSON - can be a single object or array
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
        let items = match &val {
            serde_json::Value::Array(arr) => arr.clone(),
            obj @ serde_json::Value::Object(_) => vec![obj.clone()],
            _ => vec![],
        };
        for item in &items {
            if let Some(name) = item.get("Name").and_then(|n| n.as_str()) {
                printers.push(name.to_string());
                if item.get("Default").and_then(|d| d.as_bool()).unwrap_or(false) {
                    default_printer = Some(name.to_string());
                }
            }
        }
    }

    info!("list_printers: found {} printers, default={:?}", printers.len(), default_printer);
    Ok(PrinterList { printers, default_printer })
}

#[cfg(desktop)]
#[tauri::command]
async fn list_printers() -> Result<PrinterList, String> {
    tokio::task::spawn_blocking(list_printers_sync)
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

#[cfg(mobile)]
#[tauri::command]
async fn list_printers() -> Result<PrinterList, String> {
    Err(MOBILE_UNSUPPORTED.to_string())
}

// ─── TV Window management ───

/// Only allow the TV page of the kiosk's configured server: http(s), same
/// origin as `server_url`, and a path under `/tv/`.
#[cfg_attr(mobile, allow(dead_code))]
fn validate_tv_url(url: &str, server_url: &str) -> Result<url::Url, String> {
    let parsed: url::Url = url.parse().map_err(|e| format!("URL không hợp lệ: {}", e))?;
    let server: url::Url = server_url
        .parse()
        .map_err(|e| format!("Địa chỉ server không hợp lệ: {}", e))?;
    for u in [&parsed, &server] {
        if !matches!(u.scheme(), "http" | "https") {
            return Err("Chỉ hỗ trợ địa chỉ http/https".to_string());
        }
    }
    if parsed.origin() != server.origin() {
        return Err("Địa chỉ TV phải thuộc server đã cấu hình".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URL không hợp lệ".to_string());
    }
    if !parsed.path().starts_with("/tv/") {
        return Err("Đường dẫn TV không hợp lệ".to_string());
    }
    Ok(parsed)
}

#[cfg(desktop)]
#[tauri::command]
async fn open_tv_window(
    app: tauri::AppHandle,
    url: String,
    server_url: String,
    monitor_index: Option<usize>,
) -> Result<(), String> {
    use tauri::WebviewUrl;
    use tauri::WebviewWindowBuilder;

    info!("open_tv_window: url={}, monitor_index={:?}", url, monitor_index);
    // Validate before touching any existing window.
    let parsed_url = validate_tv_url(&url, &server_url)?;

    // Đóng TV window cũ nếu có
    if let Some(existing) = app.get_webview_window("tv-display") {
        let _ = existing.destroy();
        // Đợi window cũ đóng hoàn toàn
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }

    // Thu thập thông tin monitor trước (trên main thread)
    let monitor_info = if let Some(idx) = monitor_index {
        if let Some(main_win) = app.webview_windows().values().next() {
            if let Ok(monitors) = main_win.available_monitors() {
                monitors.get(idx).map(|monitor| {
                    let pos = monitor.position();
                    let size = monitor.size();
                    let scale = monitor.scale_factor();
                    (pos.x, pos.y, size.width, size.height, scale)
                })
            } else { None }
        } else { None }
    } else { None };

    // Build window. "tv-display" is not listed in any capability, so the
    // remote TV page gets no IPC access to app/plugin commands.
    let mut builder = WebviewWindowBuilder::new(&app, "tv-display", WebviewUrl::External(parsed_url))
        .title("TV Display")
        .decorations(false);

    if let Some((x, y, w, h, scale)) = monitor_info {
        let logical_w = w as f64 / scale;
        let logical_h = h as f64 / scale;
        info!(
            "open_tv_window: monitor at ({},{}) physical {}x{} scale={} logical {}x{}",
            x, y, w, h, scale, logical_w, logical_h
        );
        builder = builder
            .position(x as f64 / scale, y as f64 / scale)
            .inner_size(logical_w, logical_h);
    } else {
        builder = builder.fullscreen(true);
    }

    let tv_window = builder.build().map_err(|e| {
        error!("open_tv_window failed: {}", e);
        format!("Không thể mở cửa sổ TV: {}", e)
    })?;

    // Set fullscreen sau delay ngắn để window ổn định trên monitor phụ
    if monitor_info.is_some() {
        let win = tv_window.clone();
        tokio::task::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            info!("open_tv_window: setting fullscreen on tv-display");
            let _ = win.set_fullscreen(true);
            let _ = win.set_always_on_top(true);
        });
    }

    Ok(())
}

#[cfg(desktop)]
#[tauri::command]
fn close_tv_window(app: tauri::AppHandle) -> Result<(), String> {
    info!("close_tv_window");
    if let Some(existing) = app.get_webview_window("tv-display") {
        existing.destroy().map_err(|e| format!("Không thể đóng TV: {}", e))?;
    }
    Ok(())
}

// Mobile (Android/iOS) has no secondary-window support.
#[cfg(mobile)]
#[tauri::command]
async fn open_tv_window(
    _app: tauri::AppHandle,
    _url: String,
    _server_url: String,
    _monitor_index: Option<usize>,
) -> Result<(), String> {
    Err("Thiết bị di động không hỗ trợ mở màn hình TV phụ".to_string())
}

#[cfg(mobile)]
#[tauri::command]
fn close_tv_window(_app: tauri::AppHandle) -> Result<(), String> {
    Ok(())
}

// ─── Print ticket image (ESC/POS raster from server PNG) ───

#[cfg(mobile)]
#[tauri::command]
async fn print_ticket_from_server(
    _server_url: String,
    _ticket_id: u64,
    _mode: String,
    _printer_name: Option<String>,
    _host: Option<String>,
    _port: Option<u16>,
) -> Result<(), String> {
    Err(MOBILE_UNSUPPORTED.to_string())
}

#[cfg(desktop)]
const MAX_TICKET_PNG_BYTES: usize = 2 * 1024 * 1024;

#[cfg(desktop)]
fn fetch_ticket_png(server_url: &url::Url, ticket_id: u64) -> Result<Vec<u8>, String> {
    let url = server_url
        .join(&format!("/api/tickets/{}/print.png", ticket_id))
        .map_err(|e| format!("URL không hợp lệ: {}", e))?;
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;
    let resp = client.get(url).send().map_err(|e| format!("Không tải được ảnh phiếu: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Tải ảnh phiếu thất bại (HTTP {})", resp.status()));
    }
    let bytes = resp.bytes().map_err(|e| format!("Không đọc được ảnh phiếu: {}", e))?;
    if bytes.is_empty() || bytes.len() > MAX_TICKET_PNG_BYTES {
        return Err("Ảnh phiếu không hợp lệ".to_string());
    }
    Ok(bytes.to_vec())
}

#[cfg(desktop)]
#[tauri::command]
async fn print_ticket_from_server(
    server_url: String,
    ticket_id: u64,
    mode: String,
    printer_name: Option<String>,
    host: Option<String>,
    port: Option<u16>,
) -> Result<(), String> {
    let base = validate_http_url(&server_url)?;
    // Validate the destination before doing any network work.
    enum Dest {
        Network(String, u16),
        Windows(String),
    }
    let dest = match mode.as_str() {
        "network" => {
            let host = host.unwrap_or_default();
            escpos::validate_host(&host)?;
            let port = port.unwrap_or(9100);
            if port == 0 {
                return Err("Cổng máy in không hợp lệ".to_string());
            }
            Dest::Network(host, port)
        }
        "windows" => {
            // Empty => system default printer (resolved in the blocking task).
            let name = printer_name.unwrap_or_default();
            if !name.trim().is_empty() {
                validate_printer_name(&name)?;
            }
            Dest::Windows(name)
        }
        _ => return Err("Chế độ in không hợp lệ".to_string()),
    };
    info!("print_ticket_from_server: ticket={}, mode={}", ticket_id, mode);

    tokio::task::spawn_blocking(move || {
        let png = fetch_ticket_png(&base, ticket_id)?;
        let data = escpos::png_to_escpos(&png)?;
        match dest {
            Dest::Network(h, p) => escpos::send_network(&h, p, &data),
            Dest::Windows(n) => {
                let n = if n.trim().is_empty() { escpos::default_printer()? } else { n };
                escpos::send_windows_raw(&n, &data)
            }
        }
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
    .map_err(|e| {
        error!("print_ticket_from_server failed: {}", e);
        e
    })
}

// ─── Print ticket ───

#[cfg_attr(mobile, allow(dead_code))]
/// Center `s` in a line of `width` characters (left padding only). Counts
/// chars, not bytes, so Vietnamese diacritics (2–3 bytes each) stay centered.
#[cfg_attr(mobile, allow(dead_code))]
fn center_line(s: &str, width: usize) -> String {
    let len = s.chars().count();
    if len >= width {
        return s.to_string();
    }
    format!("{}{}", " ".repeat((width - len) / 2), s)
}

/// Plain-text ticket for thermal printers (32 chars/line for 80mm, ASCII-safe).
#[cfg_attr(mobile, allow(dead_code))]
fn build_ticket_text(ticket_number: &str, org_name: &str, waiting_count: u32, datetime: &str) -> String {
    let w = 32usize;
    let separator: String = "-".repeat(w);
    let center = |s: &str| center_line(s, w);
    format!(
        "{sep}\n{org}\n{sep}\n\n{label}\n\n{ticket}\n\n{dt}\n{waiting}\n{sep}\n{hint}\n{sep}\n\n\n",
        sep = separator,
        org = center(org_name),
        label = center("SO THU TU"),
        ticket = center(ticket_number),
        dt = center(datetime),
        waiting = center(&format!("Dang cho: {} nguoi", waiting_count)),
        hint = center("Vui long cho goi so"),
    )
}

#[cfg(mobile)]
#[tauri::command]
async fn print_ticket_text_network(
    _host: String,
    _port: u16,
    _ticket_number: String,
    _org_name: String,
    _waiting_count: u32,
    _datetime: String,
) -> Result<(), String> {
    Err(MOBILE_UNSUPPORTED.to_string())
}

/// Text fallback for network (ESC/POS) printers: same layout as `print_ticket`, sent to port 9100.
#[cfg(desktop)]
#[tauri::command]
async fn print_ticket_text_network(
    host: String,
    port: u16,
    ticket_number: String,
    org_name: String,
    waiting_count: u32,
    datetime: String,
) -> Result<(), String> {
    escpos::validate_host(&host)?;
    if port == 0 {
        return Err("Cổng máy in không hợp lệ".to_string());
    }
    info!("print_ticket_text_network: ticket={}, {}:{}", ticket_number, host, port);
    let data = escpos::frame_text(&build_ticket_text(&ticket_number, &org_name, waiting_count, &datetime));
    tokio::task::spawn_blocking(move || escpos::send_network(&host, port, &data))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
        .map_err(|e| {
            error!("print_ticket_text_network failed: {}", e);
            e
        })
}

const MAX_PRINTER_NAME_LEN: usize = 200;

/// Reject printer names that are empty, too long or contain control chars.
#[cfg_attr(mobile, allow(dead_code))]
fn validate_printer_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("Tên máy in trống".to_string());
    }
    if name.chars().count() > MAX_PRINTER_NAME_LEN {
        return Err("Tên máy in quá dài".to_string());
    }
    if name.chars().any(|c| c.is_control()) {
        return Err("Tên máy in chứa ký tự không hợp lệ".to_string());
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
fn print_ticket(
    _ticket_number: String,
    _org_name: String,
    _waiting_count: u32,
    _datetime: String,
    _printer_name: Option<String>,
) -> Result<String, String> {
    Err(MOBILE_UNSUPPORTED.to_string())
}

#[cfg(desktop)]
#[tauri::command]
fn print_ticket(
    ticket_number: String,
    org_name: String,
    waiting_count: u32,
    datetime: String,
    printer_name: Option<String>,
) -> Result<String, String> {
    // None / empty => system default printer
    let printer: Option<String> = printer_name.filter(|p| !p.is_empty());
    if let Some(p) = &printer {
        validate_printer_name(p)?;
    }
    info!(
        "print_ticket: printer={:?}, ticket={}, org={}, waiting={}, datetime={}",
        printer, ticket_number, org_name, waiting_count, datetime
    );

    let text = build_ticket_text(&ticket_number, &org_name, waiting_count, &datetime);

    let temp_dir = std::env::temp_dir();
    let file_path = temp_dir.join("bamso_ticket.txt");
    std::fs::write(&file_path, &text).map_err(|e| format!("Không thể tạo file tạm: {}", e))?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        // The script text is a constant: the file path and printer name are
        // passed as environment variables, which PowerShell binds as plain
        // string arguments (never parsed as code).
        let mut cmd = std::process::Command::new("powershell");
        cmd.env("BAMSO_PRINT_FILE", &file_path);
        let ps_script = match &printer {
            None => "Get-Content -LiteralPath $env:BAMSO_PRINT_FILE | Out-Printer",
            Some(p) => {
                cmd.env("BAMSO_PRINTER", p);
                "Get-Content -LiteralPath $env:BAMSO_PRINT_FILE | Out-Printer -Name $env:BAMSO_PRINTER"
            }
        };

        cmd.args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| {
                error!("print_ticket: Windows print command failed: {}", e);
                format!("Không thể gọi lệnh in: {}", e)
            })?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut cmd = std::process::Command::new("lp");
        if let Some(p) = &printer {
            // argv, no shell; `-d` consumes the next argument as its value
            cmd.arg("-d").arg(p);
        }
        cmd.arg(&file_path);
        cmd.spawn().map_err(|e| {
            error!("print_ticket: Unix print command failed: {}", e);
            format!("Không thể gọi lệnh in: {}", e)
        })?;
    }

    Ok("Printed".to_string())
}

// Cache ding.mp3 bytes after first download
#[cfg(desktop)]
static DING_CACHE: OnceLock<Vec<u8>> = OnceLock::new();

/// Accept only absolute http(s) server base URLs.
#[cfg_attr(mobile, allow(dead_code))]
fn validate_http_url(raw: &str) -> Result<url::Url, String> {
    let u: url::Url = raw.parse().map_err(|e| format!("URL không hợp lệ: {}", e))?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err("Chỉ hỗ trợ địa chỉ http/https".to_string());
    }
    Ok(u)
}

#[cfg(desktop)]
const MAX_DING_BYTES: usize = 2 * 1024 * 1024;

#[cfg(desktop)]
fn download_ding(server_url: &str) -> Result<Vec<u8>, String> {
    let base = validate_http_url(server_url)?;
    let url = base
        .join("/sounds/ding.mp3")
        .map_err(|e| format!("URL không hợp lệ: {}", e))?;
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;
    let resp = client.get(url).send().map_err(|e| format!("ding request error: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("ding HTTP {}", resp.status()));
    }
    let bytes = resp.bytes().map_err(|e| format!("ding read error: {}", e))?;
    if bytes.is_empty() || bytes.len() > MAX_DING_BYTES {
        return Err("ding.mp3 không hợp lệ".to_string());
    }
    Ok(bytes.to_vec())
}

#[cfg(mobile)]
#[tauri::command]
async fn play_ding(_server_url: String) -> Result<(), String> {
    Err(MOBILE_UNSUPPORTED.to_string())
}

#[cfg(desktop)]
#[tauri::command]
async fn play_ding(server_url: String) -> Result<(), String> {
    validate_http_url(&server_url)?;
    tokio::task::spawn_blocking(move || {
        // Only cache a successful download so a transient failure can retry.
        let bytes = match DING_CACHE.get() {
            Some(b) => b,
            None => {
                let downloaded = download_ding(&server_url).map_err(|e| {
                    error!("play_ding: failed to load ding.mp3: {}", e);
                    e
                })?;
                DING_CACHE.get_or_init(|| downloaded)
            }
        };
        debug!("play_ding: loaded {} bytes", bytes.len());

        let (_stream, stream_handle) = rodio::OutputStream::try_default()
            .map_err(|e| format!("Audio output error: {}", e))?;
        let sink = rodio::Sink::try_new(&stream_handle)
            .map_err(|e| format!("Sink error: {}", e))?;

        let cursor = Cursor::new(bytes.clone());
        let source = rodio::Decoder::new(cursor)
            .map_err(|e| format!("Decode error: {}", e))?;

        sink.set_volume(0.8);
        sink.append(source);
        sink.sleep_until_end();

        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

// ─── Google TTS with file cache ───

/// A user-chosen TTS directory is only used if it is an absolute path to an
/// existing directory; it is never created.
#[cfg_attr(mobile, allow(dead_code))]
fn usable_custom_dir(custom_dir: Option<&str>) -> Option<PathBuf> {
    let dir = custom_dir.map(str::trim).filter(|d| !d.is_empty())?;
    let path = PathBuf::from(dir);
    if path.is_absolute() && path.is_dir() {
        Some(path)
    } else {
        warn!("TTS custom dir ignored (not an existing absolute directory): {}", dir);
        None
    }
}

/// Get the TTS cache directory: valid custom dir, else the app-owned
/// <app_data_dir>/tts_cache/ (the only directory this code creates).
fn get_tts_cache_dir(app: &tauri::AppHandle, custom_dir: Option<&str>) -> Result<PathBuf, String> {
    if let Some(dir) = usable_custom_dir(custom_dir) {
        return Ok(dir);
    }
    let cache_dir = app.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?
        .join("tts_cache");
    std::fs::create_dir_all(&cache_dir)
        .map_err(|e| format!("Failed to create dir {}: {}", cache_dir.display(), e))?;
    Ok(cache_dir)
}

/// Sanitize text to a safe filename: lowercase, replace spaces/special chars with _
#[cfg_attr(mobile, allow(dead_code))]
fn text_to_filename(text: &str) -> String {
    let name: String = text
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '_' { c } else { '_' })
        .collect();
    // Trim underscores and limit length on char boundaries (Vietnamese text
    // is multi-byte UTF-8, so byte slicing could panic).
    let name: String = name.trim_matches('_').chars().take(60).collect();
    let name = name.trim_end_matches('_');
    if name.is_empty() {
        return "_.mp3".to_string();
    }
    format!("{}.mp3", name)
}

/// Download TTS MP3 from Google Translate for a single word/phrase
#[cfg(desktop)]
fn download_tts(text: &str, dest: &PathBuf) -> Result<(), String> {
    let client = reqwest::blocking::Client::builder()
        .user_agent("Mozilla/5.0")
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let url = format!(
        "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=vi&q={}",
        urlencoding::encode(text)
    );

    let resp = client.get(&url).send()
        .map_err(|e| {
            error!("download_tts: request error for \"{}\": {}", text, e);
            format!("Google TTS request error: {}", e)
        })?;

    if !resp.status().is_success() {
        error!("download_tts: HTTP {} for \"{}\"", resp.status(), text);
        return Err(format!("Google TTS HTTP {}", resp.status()));
    }

    let bytes = resp.bytes()
        .map_err(|e| format!("Google TTS read error: {}", e))?;

    std::fs::write(dest, &bytes)
        .map_err(|e| format!("Failed to save TTS file: {}", e))?;

    Ok(())
}

/// Ensure a phrase has a cached MP3 file, download if missing
#[cfg(desktop)]
fn ensure_cached(cache_dir: &PathBuf, text: &str) -> Result<PathBuf, String> {
    let filename = text_to_filename(text);
    let file_path = cache_dir.join(&filename);

    if !file_path.exists() {
        info!("TTS download: \"{}\" -> {}", text, filename);
        download_tts(text, &file_path)?;
    } else {
        debug!("TTS cached: \"{}\" -> {}", text, filename);
    }

    Ok(file_path)
}

/// Speak by receiving parts (e.g. ["Mời số", "0 0 1", "đến", "Quầy 1"])
/// Each part gets its own cached MP3, then all are concatenated and played as one stream
#[cfg(mobile)]
#[tauri::command]
async fn speak_vietnamese(
    _app: tauri::AppHandle,
    _parts: Vec<String>,
    _custom_dir: Option<String>,
) -> Result<(), String> {
    Err(MOBILE_UNSUPPORTED.to_string())
}

#[cfg(desktop)]
#[tauri::command]
async fn speak_vietnamese(app: tauri::AppHandle, parts: Vec<String>, custom_dir: Option<String>) -> Result<(), String> {
    info!("speak_vietnamese: {} parts, custom_dir={:?}", parts.len(), custom_dir);
    let cache_dir = get_tts_cache_dir(&app, custom_dir.as_deref())?;

    tokio::task::spawn_blocking(move || {
        // Ensure all parts are cached, collect bytes
        let mut combined: Vec<u8> = Vec::new();
        for part in &parts {
            let part = part.trim();
            if part.is_empty() { continue; }

            let file_path = ensure_cached(&cache_dir, part)?;
            let bytes = std::fs::read(&file_path)
                .map_err(|e| format!("Failed to read: {}", e))?;
            combined.extend_from_slice(&bytes);
        }

        if combined.is_empty() {
            return Ok(());
        }

        let (_stream, stream_handle) = rodio::OutputStream::try_default()
            .map_err(|e| format!("Audio output error: {}", e))?;
        let sink = rodio::Sink::try_new(&stream_handle)
            .map_err(|e| format!("Sink error: {}", e))?;

        let cursor = Cursor::new(combined);
        let source = rodio::Decoder::new(cursor)
            .map_err(|e| format!("Decode error: {}", e))?;

        sink.set_volume(0.8);
        sink.append(source);
        sink.sleep_until_end();

        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// Pre-download all common TTS audio files for offline use
/// Emits "preload-tts-progress" events: { current, total, downloaded }
#[cfg(mobile)]
#[tauri::command]
async fn preload_tts(
    _app: tauri::AppHandle,
    _phrases: Vec<String>,
    _custom_dir: Option<String>,
) -> Result<u32, String> {
    Err(MOBILE_UNSUPPORTED.to_string())
}

#[cfg(desktop)]
#[tauri::command]
async fn preload_tts(app: tauri::AppHandle, phrases: Vec<String>, custom_dir: Option<String>) -> Result<u32, String> {
    let cache_dir = get_tts_cache_dir(&app, custom_dir.as_deref())?;

    tokio::task::spawn_blocking(move || {
        let total = phrases.len() as u32;
        let mut downloaded: u32 = 0;
        let mut current: u32 = 0;

        for phrase in &phrases {
            let phrase = phrase.trim();
            if phrase.is_empty() {
                current += 1;
                continue;
            }

            let filename = text_to_filename(phrase);
            let file_path = cache_dir.join(&filename);

            if !file_path.exists() {
                info!("TTS preload: \"{}\" -> {}", phrase, filename);
                download_tts(phrase, &file_path)?;
                downloaded += 1;
                // Small delay to avoid rate limiting
                std::thread::sleep(std::time::Duration::from_millis(300));
            }

            current += 1;
            let _ = app.emit("preload-tts-progress", serde_json::json!({
                "current": current,
                "total": total,
                "downloaded": downloaded,
            }));
        }

        Ok(downloaded)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[derive(Serialize)]
struct MachineInfo {
    hostname: String,
    ip: String,
}

#[tauri::command]
fn get_machine_info() -> MachineInfo {
    let hostname = hostname::get()
        .map(|h| h.to_string_lossy().to_string())
        .unwrap_or_default();

    let ip = local_ip_address::local_ip()
        .map(|addr| addr.to_string())
        .unwrap_or_default();

    info!("get_machine_info: hostname={}, ip={}", hostname, ip);
    MachineInfo { hostname, ip }
}

/// Open the app log directory in file explorer
#[cfg(mobile)]
#[tauri::command]
fn open_log_dir(_app: tauri::AppHandle) -> Result<String, String> {
    Err(MOBILE_UNSUPPORTED.to_string())
}

#[cfg(desktop)]
#[tauri::command]
fn open_log_dir(app: tauri::AppHandle) -> Result<String, String> {
    let log_dir = app.path().app_log_dir()
        .map_err(|e| format!("Failed to get log dir: {}", e))?;
    info!("open_log_dir: {}", log_dir.display());

    // Create the dir if it doesn't exist yet
    let _ = std::fs::create_dir_all(&log_dir);

    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&log_dir)
        .spawn()
        .map_err(|e| format!("Failed to open: {}", e))?;

    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer")
        .arg(&log_dir)
        .spawn()
        .map_err(|e| format!("Failed to open: {}", e))?;

    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open")
        .arg(&log_dir)
        .spawn()
        .map_err(|e| format!("Failed to open: {}", e))?;

    Ok(log_dir.to_string_lossy().to_string())
}

/// Get the TTS cache directory path (for display in UI)
#[tauri::command]
fn get_tts_cache_path(app: tauri::AppHandle, custom_dir: Option<String>) -> Result<String, String> {
    let dir = get_tts_cache_dir(&app, custom_dir.as_deref())?;
    Ok(dir.to_string_lossy().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let log_builder = tauri_plugin_log::Builder::new()
        .targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::LogDir { file_name: None }),
            Target::new(TargetKind::Webview),
        ])
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .rotation_strategy(RotationStrategy::KeepSome(5))
        .max_file_size(5_000_000);

    // On Android the default (Trace) level feeds back on itself: every record sent
    // to the Webview target goes through JNI, and the `jni` crate logs each call at
    // Trace — an endless log storm that freezes the UI. Cap the level on mobile.
    #[cfg(mobile)]
    let log_builder = log_builder.level(log::LevelFilter::Info);

    let builder = tauri::Builder::default()
        .plugin(log_builder.build())
        .plugin(tauri_plugin_dialog::init());

    // Autostart, updater and relaunch are desktop-only (tablets are managed via APK).
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ));

    builder
        .invoke_handler(tauri::generate_handler![
            list_monitors,
            list_printers,
            print_ticket,
            open_tv_window,
            close_tv_window,
            play_ding,
            speak_vietnamese,
            preload_tts,
            get_tts_cache_path,
            get_machine_info,
            open_log_dir,
            get_platform,
            print_ticket_from_server,
            print_ticket_text_network
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn get_platform_desktop() {
        assert_eq!(get_platform(), "desktop");
    }

    #[test]
    fn filename_vietnamese_long_does_not_panic() {
        // 2-3 byte chars; byte index 60 falls inside a char boundary.
        let text = "Mời số đến quầy tiếp nhận hồ sơ đăng ký khám chữa bệnh ưu tiên người cao tuổi";
        let f = text_to_filename(text);
        assert!(f.ends_with(".mp3"));
        let stem = f.trim_end_matches(".mp3");
        assert!(stem.chars().count() <= 60);
        assert!(stem.starts_with("mời_số_đến_quầy"));
        assert!(!stem.contains('/') && !stem.contains('\\') && !stem.contains(".."));
    }

    #[test]
    fn filename_short_and_symbols() {
        assert_eq!(text_to_filename("Quầy 1"), "quầy_1.mp3");
        assert_eq!(text_to_filename("0 0 1"), "0_0_1.mp3");
        assert_eq!(text_to_filename("../../etc/passwd"), "etc_passwd.mp3");
        assert_eq!(text_to_filename("..."), "_.mp3");
        let long = "ệ".repeat(100);
        assert_eq!(text_to_filename(&long).trim_end_matches(".mp3").chars().count(), 60);
    }

    #[test]
    fn center_line_counts_chars_not_bytes() {
        // 16 chars but 19 bytes: must get (32-16)/2 = 8 spaces, not 6.
        assert_eq!(center_line("CÔNG AN XÃ IA LE", 32), format!("{}CÔNG AN XÃ IA LE", " ".repeat(8)));
        assert_eq!(center_line("002", 32), format!("{}002", " ".repeat(14)));
        let long = "x".repeat(40);
        assert_eq!(center_line(&long, 32), long);
    }

    #[test]
    fn printer_name_validation() {
        assert!(validate_printer_name("EPSON TM-T82 Receipt").is_ok());
        assert!(validate_printer_name("Máy in quầy 1").is_ok());
        // Former PowerShell injection payload is just an odd (but harmless) name now
        // since it is passed via env var; control chars are still rejected.
        assert!(validate_printer_name("x\"; Start-Process calc; \"").is_ok());
        assert!(validate_printer_name("").is_err());
        assert!(validate_printer_name("   ").is_err());
        assert!(validate_printer_name("a\nb").is_err());
        assert!(validate_printer_name("a\rb").is_err());
        assert!(validate_printer_name("a\u{0}b").is_err());
        assert!(validate_printer_name(&"p".repeat(200)).is_ok());
        assert!(validate_printer_name(&"p".repeat(201)).is_err());
    }

    #[test]
    fn tv_url_validation() {
        let s = "http://192.168.1.10:3000";
        assert!(validate_tv_url("http://192.168.1.10:3000/tv/1", s).is_ok());
        assert!(validate_tv_url("http://192.168.1.10:3000/tv/1", "http://192.168.1.10:3000/").is_ok());
        assert!(validate_tv_url("http://evil.example:3000/tv/1", s).is_err());
        assert!(validate_tv_url("http://192.168.1.10:3001/tv/1", s).is_err());
        assert!(validate_tv_url("http://192.168.1.10:3000/admin", s).is_err());
        assert!(validate_tv_url("file:///etc/passwd", "file:///").is_err());
        assert!(validate_tv_url("javascript:alert(1)", s).is_err());
        assert!(validate_tv_url("http://u:p@192.168.1.10:3000/tv/1", s).is_err());
    }

    #[test]
    fn http_url_validation() {
        assert!(validate_http_url("http://localhost:3000").is_ok());
        assert!(validate_http_url("https://q.example").is_ok());
        assert!(validate_http_url("file:///C:/x").is_err());
        assert!(validate_http_url("smb://host/share").is_err());
    }

    #[test]
    fn custom_dir_rules() {
        assert!(usable_custom_dir(None).is_none());
        assert!(usable_custom_dir(Some("  ")).is_none());
        assert!(usable_custom_dir(Some("relative/dir")).is_none());
        let tmp = std::env::temp_dir();
        assert_eq!(usable_custom_dir(tmp.to_str()), Some(tmp.clone()));
        let missing = tmp.join("bamso-does-not-exist-xyz");
        assert!(usable_custom_dir(missing.to_str()).is_none());
        assert!(!missing.exists());
    }
}
