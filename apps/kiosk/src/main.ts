import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/500.css';
import '@fontsource/be-vietnam-pro/600.css';
import '@fontsource/be-vietnam-pro/700.css';
import '@fontsource/be-vietnam-pro/800.css';
import './style.css';
import { initLogger, log } from './logger';
import { checkForUpdates } from './updater';
import { isMobile } from './platform';
import {
  getServerUrl,
  getSavedServerUrl,
  normalizeServerUrl,
  setServerUrl,
  verifyOperatorAt,
  hasSavedServerUrl,
  verifyOperator,
  ApiError,
  getSettings,
  getAreas,
  getServiceTypes,
  getCounters,
  getQueueStatus,
  createTicket,
  connectSocket,
} from './api';
import { printTicket } from './print';
import { normalizeStation, stationFromHostname, RelayFilter } from './print-relay';
import { serversToVerify } from './server-binding';
import type { Socket } from 'socket.io-client';

let socket: Socket | null = null;
let currentAreaId: number | null = null;
let orgName = 'Queue';
let tvOpened = false;
let machineHostname = 'kiosk';
const relayFilter = new RelayFilter();

// DOM - Screens
const loginScreen = document.getElementById('login-screen')!;
const areaScreen = document.getElementById('area-screen')!;
const kioskScreen = document.getElementById('kiosk-screen')!;

// DOM - Login
const loginServerUrl = document.getElementById('login-server-url') as HTMLInputElement;
const loginUsername = document.getElementById('login-username') as HTMLInputElement;
const loginPassword = document.getElementById('login-password') as HTMLInputElement;
const loginError = document.getElementById('login-error')!;
const loginBtn = document.getElementById('login-btn')!;

// DOM - Area selector
const areaList = document.getElementById('area-list')!;
const areaLogoutBtn = document.getElementById('area-logout-btn')!;

// DOM - Kiosk
const kioskLogo = document.getElementById('kiosk-logo') as HTMLImageElement;
const kioskOrgName = document.getElementById('kiosk-org-name')!;
const kioskAreaName = document.getElementById('kiosk-area-name')!;
const serviceButtons = document.getElementById('service-buttons')!;
const kioskWaiting = document.getElementById('kiosk-waiting')!;
const kioskTime = document.getElementById('kiosk-time')!;
const kioskContact = document.getElementById('kiosk-contact')!;
const openSettingsBtn = document.getElementById('open-settings')!;
const ticketResult = document.getElementById('ticket-result')!;
const ticketResultNumber = document.getElementById('ticket-result-number')!;
const resultWaitingCount = document.getElementById('result-waiting-count')!;
const tvStatus = document.getElementById('tv-status')!;
const tvStatusText = document.getElementById('tv-status-text')!;

// DOM - Settings overlay
const settingsOverlay = document.getElementById('settings-overlay')!;
const settingsPrinter = document.getElementById('settings-printer') as HTMLSelectElement;
const settingsPrinterMode = document.getElementById('settings-printer-mode') as HTMLSelectElement;
const settingsPrinterHost = document.getElementById('settings-printer-host') as HTMLInputElement;
const settingsPrinterPort = document.getElementById('settings-printer-port') as HTMLInputElement;
const settingsPrinterWindowsGroup = document.getElementById('settings-printer-windows-group')!;
const settingsPrinterNetworkGroup = document.getElementById('settings-printer-network-group')!;
const settingsPrinterError = document.getElementById('settings-printer-error')!;
const settingsRefreshPrinters = document.getElementById('settings-refresh-printers')!;
const settingsTvEnabled = document.getElementById('settings-tv-enabled') as HTMLInputElement;
const settingsTvWarning = document.getElementById('settings-tv-warning')!;
const settingsAutostart = document.getElementById('settings-autostart') as HTMLInputElement;
const settingsSaveBtn = document.getElementById('settings-save')!;
const settingsCancelBtn = document.getElementById('settings-cancel')!;
const settingsChangeAreaBtn = document.getElementById('settings-change-area')!;
const settingsLogoutBtn = document.getElementById('settings-logout')!;
const settingsAutoPrint = document.getElementById('settings-auto-print') as HTMLInputElement;
const settingsRelayPrint = document.getElementById('settings-relay-print') as HTMLInputElement;
const settingsPrintStation = document.getElementById('settings-print-station') as HTMLInputElement;
const settingsRelayError = document.getElementById('settings-relay-error')!;
const settingsTargetStation = document.getElementById('settings-target-station') as HTMLInputElement;
const settingsTargetError = document.getElementById('settings-target-error')!;
const settingsTargetWarning = document.getElementById('settings-target-warning')!;
const updateTargetWarning = () =>
  settingsTargetWarning.classList.toggle('hidden', settingsTargetStation.value.trim() !== '');
settingsTargetStation.addEventListener('input', updateTargetWarning);
const settingsAnnounceEnabled = document.getElementById('settings-announce-enabled') as HTMLInputElement;
const settingsTestTts = document.getElementById('settings-test-tts') as HTMLInputElement;
const settingsTestDing = document.getElementById('settings-test-ding')!;
const settingsTestSpeak = document.getElementById('settings-test-speak')!;
const settingsTtsPath = document.getElementById('settings-tts-path') as HTMLInputElement;
const settingsTtsBrowse = document.getElementById('settings-tts-browse')!;
const ttsCacheInfo = document.getElementById('tts-cache-info')!;
const settingsPreloadTts = document.getElementById('settings-preload-tts')!;
const settingsPreloadStatus = document.getElementById('settings-preload-status')!;

// DOM - Settings password prompt
const settingsPasswordOverlay = document.getElementById('settings-password-overlay')!;
const settingsPasswordInput = document.getElementById('settings-password-input') as HTMLInputElement;
const settingsPasswordError = document.getElementById('settings-password-error')!;
const settingsPasswordOk = document.getElementById('settings-password-ok')!;
const settingsPasswordCancel = document.getElementById('settings-password-cancel')!;

// ─── Motion hooks (chỉ điều khiển class để chạy hiệu ứng, không đổi logic) ───

const OVERLAY_EXIT_MS = 160;
const TICKET_EXIT_MS = 200;
const overlayExitTimers = new WeakMap<HTMLElement, number>();

function openOverlay(el: HTMLElement) {
  const t = overlayExitTimers.get(el);
  if (t) { clearTimeout(t); overlayExitTimers.delete(el); }
  el.classList.remove('is-leaving');
  el.classList.remove('hidden');
}

function closeOverlay(el: HTMLElement) {
  if (el.classList.contains('hidden') || el.classList.contains('is-leaving')) return;
  el.classList.add('is-leaving');
  overlayExitTimers.set(el, window.setTimeout(() => {
    overlayExitTimers.delete(el);
    el.classList.add('hidden');
    el.classList.remove('is-leaving');
  }, OVERLAY_EXIT_MS));
}

let ticketDismissTimer: number | undefined;
let ticketExitTimer: number | undefined;

function showTicketResult() {
  clearTimeout(ticketDismissTimer);
  clearTimeout(ticketExitTimer);
  // Khởi động lại hiệu ứng "vé in ra" kể cả khi overlay đang hiển thị/đang ẩn dần
  ticketResult.classList.remove('is-leaving', 'is-showing');
  ticketResult.classList.remove('hidden');
  void ticketResult.offsetWidth;
  ticketResult.classList.add('is-showing');
}

function hideTicketResult() {
  clearTimeout(ticketDismissTimer);
  if (ticketResult.classList.contains('hidden') || ticketResult.classList.contains('is-leaving')) return;
  ticketResult.classList.add('is-leaving');
  ticketExitTimer = window.setTimeout(() => {
    ticketResult.classList.add('hidden');
    ticketResult.classList.remove('is-leaving', 'is-showing');
  }, TICKET_EXIT_MS);
}

// ─── Screens ───

function showScreen(screen: 'login' | 'area' | 'kiosk') {
  loginScreen.classList.toggle('hidden', screen !== 'login');
  areaScreen.classList.toggle('hidden', screen !== 'area');
  kioskScreen.classList.toggle('hidden', screen !== 'kiosk');
}

// ─── Init ───

let mobile = false;

async function init() {
  await initLogger();
  mobile = await isMobile();
  if (mobile) document.documentElement.classList.add('is-mobile');
  log.info('Kiosk app starting');

  updateClock();
  setInterval(updateClock, 1000);

  // Hiển thị version trên title window
  let appVersion = '';
  try {
    const { getVersion } = await import('@tauri-apps/api/app');
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    appVersion = await getVersion();
    log.info('App version: ' + appVersion);
    const title = `Queue - Lấy số v${appVersion}`;
    document.title = title;
    await getCurrentWindow().setTitle(title);
  } catch { /* không phải Tauri */ }

  // Hiển thị machine info trên login
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const machineInfo = await invoke<{ hostname: string; ip: string }>('get_machine_info');
    machineHostname = machineInfo.hostname || 'kiosk';
    log.info('Machine: ' + machineInfo.hostname + ' / ' + machineInfo.ip);
    const machineInfoEl = document.getElementById('login-machine-info');
    if (machineInfoEl) {
      const parts = [machineInfo.hostname, machineInfo.ip, appVersion ? `v${appVersion}` : ''].filter(Boolean);
      machineInfoEl.textContent = parts.join(' — ');
    }
  } catch (err) {
    console.error('Machine info error:', err);
  }

  // Kiểm tra cập nhật tự động (silent)
  if (!mobile) checkForUpdates(true);

  // Tự động khôi phục phiên từ server URL + khu vực đã lưu (không cần token:
  // kiosk chỉ dùng các API công khai)
  const savedAreaId = Number(localStorage.getItem('kiosk_area_id'));
  if (hasSavedServerUrl() && Number.isInteger(savedAreaId) && savedAreaId > 0) {
    try {
      // Kiểm tra server còn truy cập được
      await getSettings();
      currentAreaId = savedAreaId;
      log.info('Session restored for area ' + savedAreaId);
      await startKiosk();
      return;
    } catch {
      // Keep the saved binding and retry instead of leaving an editable setup
      // screen on a public device: changing the server needs operator credentials
      // that the currently bound server accepts.
      log.warn('Server unreachable, retrying');
      loginServerUrl.value = getServerUrl();
      showScreen('login');
      showError('Mất kết nối server, đang thử kết nối lại...');
      scheduleReconnect(savedAreaId);
      return;
    }
  }

  loginServerUrl.value = getServerUrl();
  showScreen('login');
}

let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleReconnect(areaId: number, delayMs = 5000) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    // Stop if an operator took over (logged in / changed area) meanwhile.
    if (Number(localStorage.getItem('kiosk_area_id')) !== areaId || currentAreaId !== null) return;
    try {
      await getSettings();
      currentAreaId = areaId;
      hideError();
      log.info('Server reachable again, session restored for area ' + areaId);
      await startKiosk();
    } catch {
      scheduleReconnect(areaId, Math.min(delayMs * 2, 30000));
    }
  }, delayMs);
}

// ─── Login ───

loginBtn.addEventListener('click', handleLogin);
loginPassword.addEventListener('keyup', (e) => { if (e.key === 'Enter') handleLogin(); });

const INVALID_SERVER_URL_MSG = 'Địa chỉ server không hợp lệ (cần http:// hoặc https://)';

async function handleLogin() {
  if (loginBtn.classList.contains('loading')) return;
  loginBtn.classList.add('loading');
  loginBtn.setAttribute('disabled', '');
  loginBtn.textContent = 'Đang đăng nhập...';

  const url = loginServerUrl.value.trim();
  const username = loginUsername.value.trim();
  const password = loginPassword.value;

  if (!url || !username || !password) {
    showError('Vui lòng nhập đầy đủ thông tin');
    loginBtn.classList.remove('loading');
    loginBtn.removeAttribute('disabled');
    loginBtn.textContent = 'Đăng nhập';
    return;
  }

  const candidate = normalizeServerUrl(url);
  if (!candidate) {
    showError(INVALID_SERVER_URL_MSG);
    loginBtn.classList.remove('loading');
    loginBtn.removeAttribute('disabled');
    loginBtn.textContent = 'Đăng nhập';
    return;
  }

  try {
    log.info('Login attempt: ' + username);
    // Bind to the candidate only after every required server accepted the operator.
    const saved = getSavedServerUrl();
    for (const base of serversToVerify(saved, candidate)) {
      try {
        await verifyOperatorAt(base, username, password);
      } catch (err) {
        if (saved && base === saved && candidate !== saved) {
          throw new ApiError(`Đổi server cần đăng nhập được trên server hiện tại (${saved}): ${(err as Error).message}`,
            err instanceof ApiError ? err.status : 0);
        }
        throw err;
      }
    }
    setServerUrl(candidate);
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    log.info('Login successful');
    localStorage.setItem('kiosk_username', username);
    loginPassword.value = '';
    hideError();
    await showAreaSelector();
  } catch (err: any) {
    log.warn('Login failed: ' + err.message);
    showError(err.message);
  }

  loginBtn.classList.remove('loading');
  loginBtn.removeAttribute('disabled');
  loginBtn.textContent = 'Đăng nhập';
}

function showError(msg: string) {
  loginError.textContent = msg;
  loginError.classList.remove('hidden');
}

function hideError() {
  loginError.classList.add('hidden');
}

// ─── Area Selector ───

async function showAreaSelector() {
  showScreen('area');

  try {
    const areas = await getAreas();
    areaList.replaceChildren();

    const active = areas.filter((a: any) => a.is_active);
    if (active.length === 0) {
      areaList.innerHTML = '<p style="color:#94a3b8; text-align:center;">Chưa có khu vực nào</p>';
      return;
    }

    active.forEach((area: any) => {
      const btn = document.createElement('button');
      btn.className = 'area-option';
      btn.textContent = area.name;
      btn.onclick = () => selectArea(area.id);
      areaList.appendChild(btn);
    });
  } catch {
    areaList.innerHTML = '<p style="color:#ef4444; text-align:center;">Không thể kết nối server</p>';
  }
}

async function selectArea(areaId: number) {
  log.info('Area selected: ' + areaId);
  currentAreaId = areaId;
  localStorage.setItem('kiosk_area_id', String(areaId));
  await startKiosk();
}

areaLogoutBtn.addEventListener('click', () => {
  localStorage.removeItem('kiosk_area_id');
  currentAreaId = null;
  showScreen('login');
});

// ─── Kiosk ───

async function startKiosk() {
  showScreen('kiosk');

  // Load org name & logo
  try {
    const settings = await getSettings();
    orgName = settings.org_name || 'Queue';
    kioskOrgName.textContent = orgName;
    const logoUrl = settings.logo ? sameOriginUrl(settings.logo) : null;
    if (logoUrl) {
      kioskLogo.src = logoUrl;
      kioskLogo.classList.remove('hidden');
    } else {
      kioskLogo.classList.add('hidden');
    }
    // Render contact phones
    try {
      const phones: Array<{ label: string; phone: string }> = JSON.parse(settings.contact_phones || '[]');
      if (Array.isArray(phones) && phones.length > 0) {
        kioskContact.replaceChildren(...phones.map(p => {
          const item = document.createElement('span');
          item.className = 'contact-item';
          if (p?.label) {
            const label = document.createElement('strong');
            label.textContent = `${p.label}:`;
            item.append(label, ' ');
          }
          item.append(String(p?.phone ?? ''));
          return item;
        }));
        kioskContact.classList.remove('hidden');
      } else {
        kioskContact.classList.add('hidden');
      }
    } catch {
      kioskContact.classList.add('hidden');
    }
  } catch { /* ignore */ }

  // Load area info
  try {
    const areas = await getAreas();
    const area = areas.find((a: any) => a.id === currentAreaId);
    kioskAreaName.textContent = area?.name || '';
  } catch { /* ignore */ }

  // Load service types
  await loadServiceButtons();
  await updateStats();

  // Connect socket
  if (socket) socket.disconnect();
  socket = connectSocket(currentAreaId!);

  socket.on('queue:status', (data: any) => {
    kioskWaiting.textContent = String(data.waiting_count);
  });
  socket.on('ticket:created', () => updateStats());
  socket.on('ticket:print', (evt: any) => {
    if (mobile) return;
    const myStation = normalizeStation(localStorage.getItem('kiosk_print_station')) ?? stationFromHostname(machineHostname);
    const enabled = localStorage.getItem('kiosk_relay_print') === 'true';
    if (relayFilter.accept(evt, myStation, enabled)) {
      log.info('Relay print: ' + evt.ticket.ticket_number + ' -> station ' + myStation);
      void printTicket({
        ticketId: evt.ticket.id,
        ticketNumber: evt.ticket.ticket_number,
        orgName,
        waitingCount: evt.waiting_count,
        serverUrl: getServerUrl(),
      });
    }
  });
  socket.on('ticket:called', (data: any) => {
    updateStats();
    if (mobile) return;
    log.info('Socket ticket:called: ' + data.ticket.ticket_number + ' -> ' + data.counter.name);
    queueAnnouncement(data.ticket.ticket_number, data.counter.name, data.serviceTypeName || '', data.announceTemplate || '');
  });
  socket.on('ticket:recalled', (data: any) => {
    if (mobile) return;
    queueAnnouncement(data.ticket.ticket_number, data.counter.name, data.serviceTypeName || '', data.announceTemplate || '');
  });
  socket.on('ticket:completed', () => updateStats());
  socket.on('ticket:skipped', () => updateStats());

  if (!mobile) tryOpenTV();
}

// Resolve a server-relative path (e.g. "/uploads/logo.png") and keep it on the server origin
function sameOriginUrl(path: string): string | null {
  try {
    const base = new URL(getServerUrl());
    const u = new URL(path, base.origin + '/');
    return u.origin === base.origin ? u.href : null;
  } catch {
    return null;
  }
}

async function loadServiceButtons() {
  if (!currentAreaId) return;
  const types = await getServiceTypes(currentAreaId);
  serviceButtons.replaceChildren();

  types.filter((t: any) => t.is_active).forEach((st: any) => {
    const btn = document.createElement('button');
    btn.className = 'service-btn';
    const prefix = document.createElement('div');
    prefix.className = 'prefix';
    prefix.textContent = String(st.prefix ?? '');
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = String(st.name ?? '');
    btn.append(prefix, name);
    btn.onclick = () => {
      if (btn.disabled) return;
      btn.classList.add('is-chosen');
      handleTakeNumber(st.id).finally(() => btn.classList.remove('is-chosen'));
    };
    serviceButtons.appendChild(btn);
  });
  serviceButtons.dataset.count = String(serviceButtons.children.length);
}

async function updateStats() {
  if (!currentAreaId) return;
  try {
    const status = await getQueueStatus(currentAreaId);
    kioskWaiting.textContent = String(status.waiting_count);
  } catch { /* ignore */ }
}

// ─── Settings ───

openSettingsBtn.addEventListener('click', () => {
  settingsPasswordInput.value = '';
  settingsPasswordError.classList.add('hidden');
  openOverlay(settingsPasswordOverlay);
  settingsPasswordInput.focus();
});

settingsPasswordOk.addEventListener('click', () => verifySettingsPassword());
settingsPasswordInput.addEventListener('keyup', (e) => { if (e.key === 'Enter') verifySettingsPassword(); });

async function verifySettingsPassword() {
  const password = settingsPasswordInput.value;
  if (!password) {
    settingsPasswordError.textContent = 'Vui lòng nhập mật khẩu';
    settingsPasswordError.classList.remove('hidden');
    return;
  }

  try {
    // Re-verify operator password via server login (token is discarded)
    const username = localStorage.getItem('kiosk_username') || 'admin';
    await verifyOperator(username, password);
    settingsPasswordInput.value = '';
    closeOverlay(settingsPasswordOverlay);
    openSettings();
  } catch (err) {
    settingsPasswordError.textContent = err instanceof ApiError && err.status === 429
      ? err.message
      : err instanceof ApiError && err.status === 401
        ? 'Mật khẩu không đúng'
        : err instanceof ApiError ? err.message : 'Không thể kết nối server';
    settingsPasswordError.classList.remove('hidden');
  }
}

settingsPasswordCancel.addEventListener('click', () => {
  closeOverlay(settingsPasswordOverlay);
});

async function loadPrinterList() {
  setPrinterPlaceholder('Đang tải...');
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const result = await invoke<{ printers: string[]; default_printer: string | null }>('list_printers');
    const savedPrinter = localStorage.getItem('kiosk_printer_name') || '';

    settingsPrinter.replaceChildren();
    if (result.printers.length === 0) {
      setPrinterPlaceholder('Không tìm thấy máy in');
    } else {
      result.printers.forEach(name => {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name + (name === result.default_printer ? ' (mặc định)' : '');
        opt.selected = savedPrinter ? name === savedPrinter : name === result.default_printer;
        settingsPrinter.appendChild(opt);
      });
    }
  } catch {
    setPrinterPlaceholder('Lỗi tải danh sách máy in');
  }
}

function setPrinterPlaceholder(text: string) {
  const opt = document.createElement('option');
  opt.value = '';
  opt.textContent = text;
  settingsPrinter.replaceChildren(opt);
}

async function openSettings() {
  openOverlay(settingsOverlay);

  if (mobile) {
    settingsTargetStation.value = localStorage.getItem('kiosk_target_station') || '';
    updateTargetWarning();
    settingsTargetError.classList.add('hidden');
    return;
  }

  // Render announcement monitor
  renderAnnounceMonitor();

  // Load TTS path setting
  settingsTtsPath.value = localStorage.getItem('kiosk_tts_path') || '';

  // Show actual TTS cache path
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const cachePath = await invoke<string>('get_tts_cache_path', { customDir: getTtsCustomDir() });
    ttsCacheInfo.textContent = `Đang dùng: ${cachePath}`;
  } catch {
    ttsCacheInfo.textContent = '';
  }
  settingsPreloadStatus.textContent = '';

  settingsPrinterMode.value = localStorage.getItem('kiosk_printer_mode') === 'network' ? 'network' : 'windows';
  settingsPrinterHost.value = localStorage.getItem('kiosk_printer_host') || '';
  settingsPrinterPort.value = localStorage.getItem('kiosk_printer_port') || '9100';
  settingsPrinterError.classList.add('hidden');
  applyPrinterModeVisibility();

  // Load printer list (không await — chạy nền để settings không bị treo)
  loadPrinterList();

  // TV toggle
  const tvEnabled = localStorage.getItem('kiosk_tv_enabled') !== 'false';
  settingsTvEnabled.checked = tvEnabled;

  // Check monitor count for warning
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const monitors: any[] = await invoke('list_monitors');
    settingsTvWarning.classList.toggle('hidden', monitors.length >= 2);
  } catch {
    settingsTvWarning.classList.remove('hidden');
  }

  // Announce audio toggle
  settingsAutoPrint.checked = localStorage.getItem('kiosk_auto_print') !== 'false';
  settingsRelayPrint.checked = localStorage.getItem('kiosk_relay_print') === 'true';
  settingsPrintStation.value = localStorage.getItem('kiosk_print_station') || stationFromHostname(machineHostname);
  settingsRelayError.classList.add('hidden');
  settingsPrintStation.setAttribute('placeholder', stationFromHostname(machineHostname));
  settingsAnnounceEnabled.checked = localStorage.getItem('kiosk_announce_enabled') !== 'false';

  // Auto-start state
  try {
    const { isEnabled } = await import('@tauri-apps/plugin-autostart');
    settingsAutostart.checked = await isEnabled();
  } catch {
    settingsAutostart.checked = false;
  }
}

function applyPrinterModeVisibility() {
  const network = settingsPrinterMode.value === 'network';
  settingsPrinterNetworkGroup.classList.toggle('hidden', !network);
  settingsPrinterWindowsGroup.classList.toggle('hidden', network);
}
settingsPrinterMode.addEventListener('change', applyPrinterModeVisibility);

settingsRefreshPrinters.addEventListener('click', () => loadPrinterList());

// Browse for TTS directory
settingsTtsBrowse.addEventListener('click', async () => {
  try {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({ directory: true, title: 'Chọn thư mục âm thanh' });
    if (selected) {
      settingsTtsPath.value = String(selected);
    }
  } catch {
    // Fallback: user types path manually
  }
});

// Preload TTS: download individual parts (static text, counters, ticket digits)
settingsPreloadTts.addEventListener('click', async () => {
  settingsPreloadTts.setAttribute('disabled', '');
  settingsPreloadStatus.textContent = 'Đang tải...';

  if (!currentAreaId) {
    settingsPreloadStatus.textContent = 'Chưa chọn khu vực';
    settingsPreloadTts.removeAttribute('disabled');
    return;
  }

  try {
    const areas = await getAreas();
    const area = areas.find((a: any) => a.id === currentAreaId) as any;
    const template: string = area?.announce_template || 'Mời số {ticket}, đến {counter}';
    const types = await getServiceTypes(currentAreaId);
    const counters = await getCounters(currentAreaId);

    // Collect unique parts to preload
    const phrases = new Set<string>();

    // 1. Static text parts from template (e.g. "Mời số", "đến")
    const staticParts = template.split(/\{ticket\}|\{counter\}|\{service\}/);
    for (const part of staticParts) {
      const cleaned = part.replaceAll(/[,.\s]+$/g, '').replaceAll(/^[,.\s]+/g, '').trim();
      if (cleaned) phrases.add(cleaned);
    }

    // 2. Counter names (e.g. "Quầy 1", "Quầy 2")
    for (const counter of counters) {
      phrases.add(counter.name);
    }

    // 3. Ticket digit combinations (e.g. "0 0 1", "0 1 0", "1 0 0")
    for (let i = 1; i <= 200; i++) {
      phrases.add(String(i).padStart(3, '0').split('').join(' '));
    }

    // 4. Service type names
    for (const st of types.filter((t: any) => t.is_active)) {
      phrases.add(st.name);
    }

    const phraseList = Array.from(phrases);
    settingsPreloadStatus.textContent = `Đang tải 0/${phraseList.length}...`;

    const { invoke } = await import('@tauri-apps/api/core');
    const { listen } = await import('@tauri-apps/api/event');

    // Listen for progress events from Rust
    const unlisten = await listen<{ current: number; total: number; downloaded: number }>('preload-tts-progress', (event) => {
      const { current, total, downloaded } = event.payload;
      settingsPreloadStatus.textContent = `Đang tải ${current}/${total} (${downloaded} mới)...`;
    });

    const downloaded = await invoke<number>('preload_tts', { phrases: phraseList, customDir: getTtsCustomDir() });
    unlisten();

    if (downloaded > 0) {
      settingsPreloadStatus.textContent = `Đã tải ${downloaded} file mới`;
    } else {
      settingsPreloadStatus.textContent = 'Đã có đủ file âm thanh';
    }
  } catch (err) {
    settingsPreloadStatus.textContent = `Lỗi: ${err}`;
  }

  settingsPreloadTts.removeAttribute('disabled');
});

settingsTestDing.addEventListener('click', async () => {
  settingsTestDing.setAttribute('disabled', '');
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('play_ding', { serverUrl: getServerUrl() });
  } catch (err) {
    console.error('Test ding error:', err);
  }
  settingsTestDing.removeAttribute('disabled');
});

settingsTestSpeak.addEventListener('click', async () => {
  const text = settingsTestTts.value.trim();
  if (!text) return;
  settingsTestSpeak.setAttribute('disabled', '');
  try {
    await speakText(text);
  } catch (err) {
    console.error('Test speak error:', err);
  }
  settingsTestSpeak.removeAttribute('disabled');
});

settingsSaveBtn.addEventListener('click', async () => {
  if (mobile) {
    const raw = settingsTargetStation.value.trim();
    if (raw === '') {
      localStorage.removeItem('kiosk_target_station');
    } else {
      const target = normalizeStation(raw);
      if (target === null) {
        settingsTargetError.textContent = 'Mã trạm in không hợp lệ';
        settingsTargetError.classList.remove('hidden');
        return;
      }
      localStorage.setItem('kiosk_target_station', target);
    }
    settingsTargetError.classList.add('hidden');
    log.info('Settings saved (mobile)');
    closeOverlay(settingsOverlay);
    return;
  }

  const printerMode = settingsPrinterMode.value === 'network' ? 'network' : 'windows';
  const printerHost = settingsPrinterHost.value.trim();
  const portText = settingsPrinterPort.value.trim();
  const printerPort = portText === '' ? 9100 : Number(portText);
  if (printerMode === 'network') {
    let printerErr = '';
    if (printerHost === '') printerErr = 'Nhập địa chỉ IP máy in';
    else if (!Number.isInteger(printerPort) || printerPort < 1 || printerPort > 65535) printerErr = 'Cổng máy in phải từ 1 đến 65535';
    if (printerErr) {
      settingsPrinterError.textContent = printerErr;
      settingsPrinterError.classList.remove('hidden');
      return;
    }
  }
  settingsPrinterError.classList.add('hidden');
  localStorage.setItem('kiosk_printer_mode', printerMode);
  localStorage.setItem('kiosk_printer_host', printerHost);
  localStorage.setItem('kiosk_printer_port', String(Number.isInteger(printerPort) && printerPort >= 1 && printerPort <= 65535 ? printerPort : 9100));

  // Empty station = fall back to the hostname default; only persist an override
  const rawStation = settingsPrintStation.value.trim();
  if (rawStation === '') {
    if (settingsRelayPrint.checked) {
      localStorage.setItem('kiosk_print_station', stationFromHostname(machineHostname));
    } else {
      localStorage.removeItem('kiosk_print_station');
    }
  } else {
    const station = normalizeStation(rawStation);
    if (station === null) {
      settingsRelayError.textContent = 'Mã trạm in không hợp lệ';
      settingsRelayError.classList.remove('hidden');
      return;
    }
    if (station === stationFromHostname(machineHostname) && !settingsRelayPrint.checked) {
      localStorage.removeItem('kiosk_print_station');
    } else {
      localStorage.setItem('kiosk_print_station', station);
    }
  }
  settingsRelayError.classList.add('hidden');
  localStorage.setItem('kiosk_relay_print', String(settingsRelayPrint.checked));
  log.info('Settings saved');
  localStorage.setItem('kiosk_printer_name', settingsPrinter.value);
  localStorage.setItem('kiosk_auto_print', String(settingsAutoPrint.checked));
  const tvWasEnabled = localStorage.getItem('kiosk_tv_enabled') !== 'false';
  const tvNowEnabled = settingsTvEnabled.checked;
  localStorage.setItem('kiosk_tv_enabled', String(tvNowEnabled));
  localStorage.setItem('kiosk_announce_enabled', String(settingsAnnounceEnabled.checked));
  localStorage.setItem('kiosk_tts_path', settingsTtsPath.value.trim());

  try {
    const { enable, disable } = await import('@tauri-apps/plugin-autostart');
    if (settingsAutostart.checked) {
      await enable();
    } else {
      await disable();
    }
  } catch (err) {
    console.error('Autostart error:', err);
  }

  closeOverlay(settingsOverlay);

  // Mở hoặc đóng TV khi thay đổi setting
  if (tvNowEnabled && !tvWasEnabled) {
    tryOpenTV(true);
  } else if (!tvNowEnabled && tvWasEnabled) {
    closeTV();
  }
});

settingsCancelBtn.addEventListener('click', () => {
  closeOverlay(settingsOverlay);
});

document.getElementById('settings-open-log')!.addEventListener('click', async () => {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_log_dir');
  } catch (err) {
    console.error('Open log dir error:', err);
  }
});

settingsChangeAreaBtn.addEventListener('click', () => {
  closeOverlay(settingsOverlay);
  localStorage.removeItem('kiosk_area_id');
  if (socket) socket.disconnect();
  showAreaSelector();
});

settingsLogoutBtn.addEventListener('click', () => {
  log.info('User logged out');
  closeOverlay(settingsOverlay);
  localStorage.removeItem('kiosk_area_id');
  if (socket) socket.disconnect();
  currentAreaId = null;
  showScreen('login');
});

// ─── Take Number ───

let isTakingNumber = false;
async function handleTakeNumber(serviceTypeId: number) {
  if (isTakingNumber) return;
  isTakingNumber = true;

  // Disable all service buttons during request
  const allBtns = serviceButtons.querySelectorAll('.service-btn') as NodeListOf<HTMLButtonElement>;
  allBtns.forEach(b => { b.disabled = true; b.classList.add('loading'); });

  try {
    log.info('Creating ticket for serviceType=' + serviceTypeId);
    const ticket = mobile
      ? await createTicket(serviceTypeId, localStorage.getItem('kiosk_target_station') || undefined)
      : await createTicket(serviceTypeId);
    log.info('Ticket created: ' + ticket.ticket_number);
    const status = await getQueueStatus(currentAreaId!);

    ticketResultNumber.textContent = ticket.ticket_number;
    resultWaitingCount.textContent = String(status.waiting_count);
    document.getElementById('ticket-pickup-hint')!.classList.toggle(
      'hidden', !(mobile && localStorage.getItem('kiosk_target_station')));
    showTicketResult();

    if (!mobile && localStorage.getItem('kiosk_auto_print') !== 'false') {
      log.info('Auto-printing ticket: ' + ticket.ticket_number);
      void printTicket({
        ticketId: ticket.id,
        ticketNumber: ticket.ticket_number,
        orgName,
        waitingCount: status.waiting_count,
        serverUrl: getServerUrl(),
      });
    }

    ticketDismissTimer = window.setTimeout(hideTicketResult, 5000);
  } catch (err: any) {
    log.error('Ticket creation failed: ' + err.message);
    const isRateLimited = err instanceof ApiError && err.status === 429;
    import('@tauri-apps/plugin-dialog').then(({ message }) =>
      message(err.message || 'Lỗi lấy số', {
        title: isRateLimited ? 'Vui lòng chờ' : 'Lỗi',
        kind: isRateLimited ? 'warning' : 'error',
      })
    ).catch(() => {});
  } finally {
    isTakingNumber = false;
    allBtns.forEach(b => { b.disabled = false; b.classList.remove('loading'); });
  }
}

ticketResult.addEventListener('click', () => {
  hideTicketResult();
});

// ─── Announcement Queue (phát từ Rust, tuần tự) ───

interface AnnounceItem {
  ticketNumber: string;
  counterName: string;
  serviceTypeName: string;
  template: string;
  time?: string;
}

const announceQueue: AnnounceItem[] = [];
const announceHistory: AnnounceItem[] = [];
let currentAnnounce: AnnounceItem | null = null;
let isAnnouncing = false;

// DOM - Announce monitor
const announceCurrent = document.getElementById('announce-current')!;
const announceCurrentText = document.getElementById('announce-current-text')!;
const announcePendingSection = document.getElementById('announce-pending-section')!;
const announcePendingCount = document.getElementById('announce-pending-count')!;
const announcePendingList = document.getElementById('announce-pending-list')!;
const announceHistorySection = document.getElementById('announce-history-section')!;
const announceHistoryList = document.getElementById('announce-history-list')!;
const announceEmpty = document.getElementById('announce-empty')!;

function formatAnnounceLabel(item: AnnounceItem): string {
  return `${item.ticketNumber} → ${item.counterName}`;
}

function renderAnnounceMonitor() {
  const hasAnything = currentAnnounce || announceQueue.length > 0 || announceHistory.length > 0;
  announceEmpty.classList.toggle('hidden', !!hasAnything);

  // Current
  if (currentAnnounce) {
    announceCurrent.classList.remove('hidden');
    announceCurrentText.textContent = `Đang phát: ${formatAnnounceLabel(currentAnnounce)}`;
  } else {
    announceCurrent.classList.add('hidden');
  }

  // Pending
  if (announceQueue.length > 0) {
    announcePendingSection.classList.remove('hidden');
    announcePendingCount.textContent = String(announceQueue.length);
    announcePendingList.replaceChildren();
    announceQueue.forEach(item => {
      const li = document.createElement('li');
      li.textContent = formatAnnounceLabel(item);
      announcePendingList.appendChild(li);
    });
  } else {
    announcePendingSection.classList.add('hidden');
  }

  // History
  if (announceHistory.length > 0) {
    announceHistorySection.classList.remove('hidden');
    announceHistoryList.replaceChildren();
    // Show newest first
    for (let i = announceHistory.length - 1; i >= 0; i--) {
      const item = announceHistory[i];
      const li = document.createElement('li');
      li.textContent = `${item.time} — ${formatAnnounceLabel(item)}`;
      announceHistoryList.appendChild(li);
    }
  } else {
    announceHistorySection.classList.add('hidden');
  }
}

function getTtsCustomDir(): string | undefined {
  return localStorage.getItem('kiosk_tts_path') || undefined;
}

// Speak parts via Rust Google TTS (each part cached separately, played as one stream)
async function speakParts(parts: string[]): Promise<void> {
  const filtered = parts.map(p => p.trim()).filter(p => p.length > 0);
  if (filtered.length === 0) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('speak_vietnamese', { parts: filtered, customDir: getTtsCustomDir() });
}

// For test button — single text string spoken as one part
async function speakText(text: string): Promise<void> {
  await speakParts([text]);
}

function queueAnnouncement(ticketNumber: string, counterName: string, serviceTypeName: string, template: string) {
  if (localStorage.getItem('kiosk_announce_enabled') === 'false') return;
  log.info('Queuing announcement: ' + ticketNumber + ' -> ' + counterName);
  announceQueue.push({ ticketNumber, counterName, serviceTypeName, template });
  renderAnnounceMonitor();
  if (!isAnnouncing) processNextAnnouncement();
}

// Split template into parts: static text + dynamic (ticket, counter, service)
// e.g. "Mời số {ticket}, đến {counter}" → ["Mời số", "0 0 1", "đến", "Quầy 1"]
function buildAnnounceParts(ticketNumber: string, counterName: string, serviceTypeName: string, template: string): string[] {
  const digits = ticketNumber.replaceAll(/\D/g, '');
  // Split template by placeholders, keeping the delimiters
  const parts: string[] = [];
  const regex = /\{ticket\}|\{counter\}|\{service\}/g;
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(template)) !== null) {
    // Static text before this placeholder
    const before = template.slice(lastIndex, match.index).replaceAll(/[,.\s]+$/g, '').trim();
    if (before) parts.push(before);
    // Dynamic value
    if (match[0] === '{ticket}') parts.push(digits);
    else if (match[0] === '{counter}') parts.push(counterName);
    else if (match[0] === '{service}') parts.push(serviceTypeName);
    lastIndex = match.index + match[0].length;
  }
  // Remaining static text
  const remaining = template.slice(lastIndex).replaceAll(/^[,.\s]+/g, '').trim();
  if (remaining) parts.push(remaining);
  return parts;
}

async function processNextAnnouncement() {
  if (announceQueue.length === 0) {
    isAnnouncing = false;
    currentAnnounce = null;
    renderAnnounceMonitor();
    return;
  }
  isAnnouncing = true;
  const item = announceQueue.shift()!;
  currentAnnounce = item;
  renderAnnounceMonitor();

  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('play_ding', { serverUrl: getServerUrl() });
    const parts = buildAnnounceParts(item.ticketNumber, item.counterName, item.serviceTypeName, item.template);
    await speakParts(parts);
  } catch (err) {
    console.error('Announce error:', err);
  }

  // Move to history
  item.time = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  announceHistory.push(item);
  // Keep max 20 history items
  if (announceHistory.length > 20) announceHistory.shift();
  currentAnnounce = null;
  renderAnnounceMonitor();

  processNextAnnouncement();
}

// ─── TV Display ───

async function openTV(monitorIndex?: number) {
  if (tvOpened) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const url = `${getServerUrl()}/tv/${encodeURIComponent(String(currentAreaId))}`;
    log.info('Opening TV display: ' + url + ', monitor=' + (monitorIndex ?? 'default'));
    await invoke('open_tv_window', { url, serverUrl: getServerUrl(), monitorIndex: monitorIndex ?? null });
    tvOpened = true;
    tvStatus.classList.remove('hidden');
    tvStatusText.textContent = monitorIndex != null
      ? `Đang hiển thị trên màn hình ${monitorIndex + 1}`
      : 'Đang hiển thị TV';
  } catch (err) {
    console.error('Open TV error:', err);
  }
}

async function closeTV() {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('close_tv_window');
  } catch { /* ignore */ }
  tvOpened = false;
  tvStatus.classList.add('hidden');
}

async function tryOpenTV(manual = false) {
  if (localStorage.getItem('kiosk_tv_enabled') === 'false') return;
  if (tvOpened) return;

  try {
    const { invoke } = await import('@tauri-apps/api/core');

    // Retry lấy danh sách monitor (có thể chưa sẵn sàng ngay)
    let monitors: any[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      monitors = await invoke('list_monitors');
      if (monitors.length > 0) break;
      await new Promise(r => setTimeout(r, 500));
    }

    log.info('tryOpenTV: detected ' + monitors.length + ' monitors, manual=' + manual);

    if (monitors.length >= 2) {
      // Tìm index màn hình phụ
      const secondaryIdx = monitors.findIndex((m: any) => !m.is_primary);
      await openTV(secondaryIdx >= 0 ? secondaryIdx : 1);
    } else if (manual) {
      // User chủ động bật từ settings → mở TV trên cùng màn hình
      await openTV();
    } else {
      // Tự động khi khởi động, chỉ 1 màn hình → bỏ qua
      log.info('tryOpenTV: only 1 monitor detected, skipping auto TV');
    }
  } catch (err) {
    log.error('tryOpenTV error: ' + err);
  }
}

// Nhấn nhẹ số "Đang chờ" khi giá trị thay đổi
let lastWaitingText = kioskWaiting.textContent;
new MutationObserver(() => {
  if (kioskWaiting.textContent === lastWaitingText) return;
  lastWaitingText = kioskWaiting.textContent;
  kioskWaiting.classList.remove('is-updated');
  void kioskWaiting.offsetWidth;
  kioskWaiting.classList.add('is-updated');
}).observe(kioskWaiting, { childList: true, characterData: true, subtree: true });

// ─── Clock ───

function updateClock() {
  const now = new Date();
  kioskTime.textContent = now.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

// Tắt menu chuột phải mặc định của webview (trừ ô nhập liệu)
document.addEventListener('contextmenu', (e) => {
  const target = e.target as HTMLElement | null;
  if (target?.closest('input, textarea, [contenteditable="true"]')) return;
  e.preventDefault();
});

// Start
init();
