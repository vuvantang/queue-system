//! ESC/POS raster printing: converts the server's ticket PNG into a
//! `GS v 0` raster stream and sends it to a thermal printer.

use std::io::Write;
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

/// Maximum printable width in dots (80mm paper).
pub const MAX_WIDTH: u32 = 576;
/// Maximum ticket image height in rows (guards decode buffer allocation).
pub const MAX_HEIGHT: u32 = 4000;
const MAX_ROWS_PER_BLOCK: usize = 255;

/// Decode a PNG (1/8-bit gray, gray+alpha, RGB, RGBA, palette) into ESC/POS
/// bytes. Pixels with luminance < 128 are printed black.
pub fn png_to_escpos(png_bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png_bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|e| format!("PNG không hợp lệ: {}", e))?;
    let (width, height) = {
        let i = reader.info();
        (i.width, i.height)
    };
    if width == 0 || height == 0 {
        return Err("Ảnh phiếu rỗng".to_string());
    }
    if height > MAX_HEIGHT {
        return Err(format!("Ảnh phiếu quá cao ({} > {})", height, MAX_HEIGHT));
    }
    if width > MAX_WIDTH {
        return Err(format!("Ảnh phiếu quá rộng ({} > {})", width, MAX_WIDTH));
    }
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let frame = reader
        .next_frame(&mut buf)
        .map_err(|e| format!("Không giải mã được PNG: {}", e))?;
    let channels = match frame.color_type {
        png::ColorType::Grayscale => 1,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        png::ColorType::Indexed => return Err("PNG dạng bảng màu không được hỗ trợ".to_string()),
    };
    let (w, h) = (width as usize, height as usize);
    let row_bytes = w.div_ceil(8);
    let is_black = |x: usize, y: usize| -> bool {
        let p = &buf[y * frame.line_size + x * channels..][..channels];
        let lum = if channels >= 3 {
            (p[0] as u32 + p[1] as u32 + p[2] as u32) / 3
        } else {
            p[0] as u32
        };
        lum < 128
    };

    let mut out = vec![0x1B, 0x40];
    let mut y0 = 0;
    while y0 < h {
        let rows = (h - y0).min(MAX_ROWS_PER_BLOCK);
        out.extend_from_slice(&[
            0x1D, 0x76, 0x30, 0x00,
            (row_bytes & 0xFF) as u8, (row_bytes >> 8) as u8,
            (rows & 0xFF) as u8, (rows >> 8) as u8,
        ]);
        for y in y0..y0 + rows {
            for bx in 0..row_bytes {
                let mut byte = 0u8;
                for bit in 0..8 {
                    let x = bx * 8 + bit;
                    if x < w && is_black(x, y) {
                        byte |= 0x80 >> bit;
                    }
                }
                out.push(byte);
            }
        }
        y0 += rows;
    }
    out.extend_from_slice(&[0x1B, 0x64, 0x04, 0x1D, 0x56, 0x42, 0x00]);
    Ok(out)
}

/// Host must be a hostname/IPv4/IPv6 literal: no whitespace or control chars.
pub fn validate_host(host: &str) -> Result<(), String> {
    if host.is_empty() || host.len() > 253 {
        return Err("Địa chỉ máy in không hợp lệ".to_string());
    }
    if !host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':')) {
        return Err("Địa chỉ máy in chứa ký tự không hợp lệ".to_string());
    }
    Ok(())
}

/// Wrap plain text for a thermal printer: init, text, feed 4 lines, partial cut.
pub fn frame_text(text: &str) -> Vec<u8> {
    let mut out = vec![0x1B, 0x40];
    out.extend_from_slice(text.as_bytes());
    out.extend_from_slice(&[0x1B, 0x64, 4, 0x1D, 0x56, 66, 0]);
    out
}

pub fn send_network(host: &str, port: u16, data: &[u8]) -> Result<(), String> {
    validate_host(host)?;
    if port == 0 {
        return Err("Cổng máy in không hợp lệ".to_string());
    }
    let addr = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("Không phân giải được địa chỉ máy in: {}", e))?
        .next()
        .ok_or_else(|| "Không phân giải được địa chỉ máy in".to_string())?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(3))
        .map_err(|e| format!("Không kết nối được máy in {}:{}: {}", host, port, e))?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|e| format!("Lỗi cấu hình kết nối: {}", e))?;
    stream.write_all(data).map_err(|e| format!("Gửi dữ liệu tới máy in thất bại: {}", e))?;
    stream.flush().map_err(|e| format!("Gửi dữ liệu tới máy in thất bại: {}", e))?;
    Ok(())
}

/// Name of the system default printer (Windows), or empty on other platforms
/// where `lp` without `-d` already targets the default.
#[cfg(windows)]
pub fn default_printer() -> Result<String, String> {
    use windows_sys::Win32::Graphics::Printing::GetDefaultPrinterW;
    let mut len: u32 = 0;
    // SAFETY: a null buffer with len 0 only queries the required length (in chars, incl. NUL).
    unsafe { GetDefaultPrinterW(std::ptr::null_mut(), &mut len) };
    if len == 0 {
        return Err("Chưa đặt máy in mặc định".to_string());
    }
    let mut buf = vec![0u16; len as usize];
    // SAFETY: `buf` holds `len` u16s as reported by the first call.
    if unsafe { GetDefaultPrinterW(buf.as_mut_ptr(), &mut len) } == 0 {
        return Err("Không lấy được máy in mặc định".to_string());
    }
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Ok(String::from_utf16_lossy(&buf[..end]))
}

#[cfg(not(windows))]
pub fn default_printer() -> Result<String, String> {
    Ok(String::new())
}

#[cfg(windows)]
pub fn send_windows_raw(printer: &str, data: &[u8]) -> Result<(), String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Graphics::Printing::{
        ClosePrinter, EndDocPrinter, EndPagePrinter, OpenPrinterW, StartDocPrinterW,
        StartPagePrinter, WritePrinter, DOC_INFO_1W, PRINTER_HANDLE,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let name = wide(printer);
    let mut handle = PRINTER_HANDLE { Value: null_mut() };
    // SAFETY: `name` is NUL-terminated and outlives the call; `handle` is a valid out pointer.
    if unsafe { OpenPrinterW(name.as_ptr(), &mut handle, null()) } == 0 {
        return Err(format!("Không mở được máy in \"{}\"", printer));
    }

    let mut doc_name = wide("Bamso ticket");
    let mut datatype = wide("RAW");
    let doc = DOC_INFO_1W {
        pDocName: doc_name.as_mut_ptr(),
        pOutputFile: null_mut(),
        pDatatype: datatype.as_mut_ptr(),
    };

    // SAFETY: handle is valid until ClosePrinter; `doc`, `doc_name` and `datatype`
    // outlive the calls; `data` is a valid slice of `len` bytes.
    let result = unsafe {
        if StartDocPrinterW(handle, 1, &doc) == 0 {
            Err("Không bắt đầu được tác vụ in".to_string())
        } else {
            let r = if StartPagePrinter(handle) == 0 {
                Err("Không bắt đầu được trang in".to_string())
            } else {
                let mut written: u32 = 0;
                let ok = WritePrinter(
                    handle,
                    data.as_ptr() as *const core::ffi::c_void,
                    data.len() as u32,
                    &mut written,
                );
                EndPagePrinter(handle);
                if ok == 0 || written as usize != data.len() {
                    Err("Gửi dữ liệu tới máy in thất bại".to_string())
                } else {
                    Ok(())
                }
            };
            EndDocPrinter(handle);
            r
        }
    };
    // SAFETY: handle was opened above.
    unsafe { ClosePrinter(handle) };
    result
}

/// Non-Windows desktop: best-effort via CUPS (`lp -o raw`).
#[cfg(not(windows))]
pub fn send_windows_raw(printer: &str, data: &[u8]) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let path = std::env::temp_dir().join(format!(
        "bamso_ticket_{}_{}.escpos",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::write(&path, data).map_err(|e| format!("Không thể tạo file tạm: {}", e))?;
    let mut cmd = std::process::Command::new("lp");
    // Empty name => CUPS default destination.
    if !printer.is_empty() {
        cmd.arg("-d").arg(printer);
    }
    let out = cmd.args(["-o", "raw"]).arg(&path).output();
    let _ = std::fs::remove_file(&path);
    let out = out.map_err(|e| format!("Không gọi được lệnh lp: {}", e))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("lp thất bại: {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_png(w: u32, h: u32, black: &[(u32, u32)]) -> Vec<u8> {
        let mut pixels = vec![255u8; (w * h) as usize];
        for &(x, y) in black {
            pixels[(y * w + x) as usize] = 0;
        }
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, w, h);
            enc.set_color(png::ColorType::Grayscale);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header().unwrap().write_image_data(&pixels).unwrap();
        }
        out
    }

    fn make_png_1bit(w: u32, h: u32) -> Vec<u8> {
        // All rows 0b10000000...: first pixel white(1) -> use 0x7F pattern: first pixel black.
        let row_bytes = (w as usize).div_ceil(8);
        let mut data = vec![0xFFu8; row_bytes * h as usize];
        data[0] = 0x7F;
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, w, h);
            enc.set_color(png::ColorType::Grayscale);
            enc.set_depth(png::BitDepth::One);
            enc.write_header().unwrap().write_image_data(&data).unwrap();
        }
        out
    }

    fn find(hay: &[u8], needle: &[u8]) -> Vec<usize> {
        (0..=hay.len().saturating_sub(needle.len()))
            .filter(|&i| &hay[i..i + needle.len()] == needle)
            .collect()
    }

    #[test]
    fn header_and_footer_bytes() {
        let out = png_to_escpos(&make_png(8, 1, &[])).unwrap();
        assert_eq!(&out[..2], &[0x1B, 0x40]);
        assert_eq!(&out[out.len() - 7..], &[0x1B, 0x64, 0x04, 0x1D, 0x56, 0x42, 0x00]);
    }

    #[test]
    fn raster_dimensions() {
        let out = png_to_escpos(&make_png(16, 3, &[])).unwrap();
        assert_eq!(find(&out, &[0x1D, 0x76, 0x30, 0x00, 0x02, 0x00, 0x03, 0x00]).len(), 1);
    }

    #[test]
    fn black_pixel_sets_msb() {
        let out = png_to_escpos(&make_png(8, 2, &[(0, 0)])).unwrap();
        assert_eq!(out[2 + 8], 0x80);
        assert_eq!(out[2 + 8 + 1], 0x00);
    }

    #[test]
    fn one_bit_png_black_pixel_sets_msb() {
        let out = png_to_escpos(&make_png_1bit(8, 1)).unwrap();
        assert_eq!(out[2 + 8], 0x80);
    }

    #[test]
    fn splits_into_255_row_blocks() {
        let out = png_to_escpos(&make_png(8, 300, &[])).unwrap();
        assert_eq!(find(&out, &[0x1D, 0x76, 0x30, 0x00, 0x01, 0x00, 0xFF, 0x00]).len(), 1);
        assert_eq!(find(&out, &[0x1D, 0x76, 0x30, 0x00, 0x01, 0x00, 45, 0x00]).len(), 1);
    }

    #[test]
    fn rejects_wider_than_576() {
        assert!(png_to_escpos(&make_png(600, 1, &[])).is_err());
        assert!(png_to_escpos(&make_png(576, 1, &[])).is_ok());
    }

    #[test]
    fn rejects_taller_than_4000() {
        assert!(png_to_escpos(&make_png(8, 4001, &[])).is_err());
        assert!(png_to_escpos(&make_png(8, 4000, &[])).is_ok());
    }

    #[test]
    fn rejects_garbage() {
        assert!(png_to_escpos(b"not a png").is_err());
    }

    #[test]
    fn host_validation() {
        assert!(validate_host("192.168.1.50").is_ok());
        assert!(validate_host("printer-1.lan").is_ok());
        assert!(validate_host("::1").is_ok());
        assert!(validate_host("").is_err());
        assert!(validate_host("a b").is_err());
        assert!(validate_host("a\nb").is_err());
        assert!(validate_host(&"a".repeat(254)).is_err());
    }

    #[test]
    fn network_unreachable_fails_fast() {
        let port = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let t = std::time::Instant::now();
        assert!(send_network("127.0.0.1", port, b"x").is_err());
        assert!(t.elapsed() < Duration::from_millis(3500));
    }

    #[test]
    fn network_sends_bytes() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            use std::io::Read;
            let (mut s, _) = l.accept().unwrap();
            let mut got = Vec::new();
            s.read_to_end(&mut got).unwrap();
            got
        });
        send_network("127.0.0.1", port, &[1, 2, 3, 0x1B, 0x40]).unwrap();
        assert_eq!(h.join().unwrap(), vec![1, 2, 3, 0x1B, 0x40]);
    }

    #[test]
    fn text_framing_sent_over_network() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            use std::io::Read;
            let (mut s, _) = l.accept().unwrap();
            let mut got = Vec::new();
            s.read_to_end(&mut got).unwrap();
            got
        });
        send_network("127.0.0.1", port, &frame_text("HI\n")).unwrap();
        assert_eq!(
            h.join().unwrap(),
            vec![0x1B, 0x40, b'H', b'I', b'\n', 0x1B, 0x64, 4, 0x1D, 0x56, 66, 0]
        );
    }
}
