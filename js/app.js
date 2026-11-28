/**
 * ============================================================================
 * DỰ ÁN CUỘC THI KHKT CẤP THÀNH PHỐ NĂM HỌC 2026 - 2027 (TT 84/2026/TT-BGDĐT)
 * ĐỀ TÀI: HỆ THỐNG IoT CẢNH BÁO SỚM BẠO LỰC HỌC ĐƯỜNG VÀ AN TOÀN WC
 * Đơn vị: Trường THCS Nguyễn Công Trứ
 * FILE: app.js - XỬ LÝ DASHBOARD ĐA TAB, ĐỒNG BỘ PHẦN CỨNG 100% (CHUẨN MOBILE)
 * ============================================================================
 */

// --- 1. KIỂM TRA ĐĂNG NHẬP (SESSION STORAGE) ---
function checkAuth() {
  if (window.location.protocol === 'file:') return;
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('tg') === '1' || navigator.userAgent.includes('Telegram')) {
    sessionStorage.setItem('khkt_logged_in', 'true');
    return;
  }
  const loggedIn = sessionStorage.getItem('khkt_logged_in');
  if (!loggedIn) {
    window.location.href = 'index.html';
  }
}
checkAuth();

function handleLogout() {
  if (confirm("Bạn có chắc muốn đăng xuất khỏi Trung Tâm Giám Sát?")) {
    sessionStorage.removeItem('khkt_logged_in');
    sessionStorage.removeItem('khkt_user');
    window.location.href = 'index.html';
  }
}

// --- 2. ĐỒNG HỒ THỜI GIAN THỰC ---
function updateClock() {
  const now = new Date();
  const timeStr = now.toLocaleTimeString('vi-VN', { hour12: false });
  const dateStr = now.toLocaleDateString('vi-VN');
  const clockElem = document.getElementById('liveClock');
  if (clockElem) clockElem.innerText = `${timeStr} - ${dateStr}`;
}
setInterval(updateClock, 1000);
updateClock();

const initTimeElem = document.getElementById('initialLogTime');
const mobileInitTimeElem = document.getElementById('mobileInitialLogTime');
if (initTimeElem) {
  const now = new Date();
  const tStr = `${now.toLocaleTimeString('vi-VN')} - ${now.toLocaleDateString('vi-VN')}`;
  initTimeElem.innerText = tStr;
  if (mobileInitTimeElem) mobileInitTimeElem.innerText = now.toLocaleTimeString('vi-VN');
}

// --- 3. ĐIỀU HƯỚNG TABS (GIÁM SÁT vs CÀI ĐẶT) ---
function switchTab(tabName) {
  const btnMonitor = document.getElementById('tabBtnMonitor');
  const btnSettings = document.getElementById('tabBtnSettings');
  const contentMonitor = document.getElementById('tabContentMonitor');
  const contentSettings = document.getElementById('tabContentSettings');

  if (tabName === 'monitor') {
    btnMonitor.classList.add('active');
    btnSettings.classList.remove('active');
    contentMonitor.classList.add('active');
    contentSettings.classList.remove('active');
  } else if (tabName === 'settings') {
    btnSettings.classList.add('active');
    btnMonitor.classList.remove('active');
    contentSettings.classList.add('active');
    contentMonitor.classList.remove('active');
  }
}

// --- 4. KẾT NỐI MÁY CHỦ ĐÁM MÂY VERCEL CLOUD SERVERLESS 24/7 ---
const apiBaseUrl = ''; // Mặc định chạy trực tiếp trên máy chủ Đám mây Vercel Cloud Serverless 24/7
let isUserEditingSettings = false;
let isSavingLogicSettings = false;
let sliderEditTimer = null;
let pendingLogicSettings = null;

// Lắng nghe người dùng kéo slider để không bị dữ liệu tải về đè lên lúc đang kéo
function setupSliderListeners() {
  ['inputMaxOccupancy', 'inputStayTimeout'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    ['pointerdown', 'mousedown', 'touchstart', 'input'].forEach((ev) => {
      el.addEventListener(ev, () => {
        clearTimeout(sliderEditTimer);
        isUserEditingSettings = true;
      });
    });
    ['pointerup', 'mouseup', 'touchend', 'change'].forEach((ev) => {
      el.addEventListener(ev, () => {
        clearTimeout(sliderEditTimer);
        sliderEditTimer = setTimeout(() => {
          isUserEditingSettings = false;
        }, 2500);
      });
    });
  });
}

// --- 5. QUẢN LÝ TRẠNG THÁI (STATE MANAGEMENT) ---
let isEsp32Online = false;
let currentAlertLevel = 0; // 0: Normal, 1: Smoke, 2: Violence, 3: Overcrowded, 4: Overtime
let configuredStayTimeoutMin = 10;
let configuredMaxOccupancy = 3;
let currentConnectedWifi = "Chưa kết nối";

let audioContext = null;
let mediaStream = null;
let analyser = null;
let visualizerAnimationId = null;
let pttSourceNode = null;
let pttProcessorNode = null;
let pttSilentGainNode = null;
let pttRecordedChunks = [];
let pttRecordedSamples = 0;
let pttRecordStartMs = 0;
let pttTimerInterval = null;
const PTT_TARGET_SAMPLE_RATE = 8000;
const PTT_MAX_DURATION_SEC = 6;
const PTT_MIN_DURATION_SEC = 0.25;

let previousOnlineStatus = null;
let lastGoodOnlineAt = 0;
let latestStatusSeq = 0;
let pendingResetUntil = 0;
let isPttActive = false;
let pttSessionId = 0;
let lastTouchTimestamp = 0;

function updateDynamicThresholdLabels() {
  const lblStayRule = document.getElementById('lblStayMetricRule');
  if (lblStayRule) lblStayRule.innerText = `>${configuredStayTimeoutMin}P`;

  const lblHwOvertime = document.getElementById('lblHwOvertimeMin');
  if (lblHwOvertime) lblHwOvertime.innerText = String(configuredStayTimeoutMin);

  const valStayLimit = document.getElementById('valStayLimit');
  if (valStayLimit) valStayLimit.innerText = `/ ${configuredStayTimeoutMin}p`;
}

function updateHardwareControlsState(isOnline) {
  const buttons = document.querySelectorAll('#hardwareTestCard button[data-hw-btn]');
  buttons.forEach((btn) => {
    btn.disabled = !isOnline;
  });

  const badge = document.getElementById('hardwareTestBadge');
  if (badge) {
    if (isOnline) {
      badge.className = 'badge badge-success';
      badge.innerText = 'ESP32 Trực Tuyến • Sẵn Sàng';
    } else {
      badge.className = 'badge badge-warning';
      badge.innerText = 'Chờ ESP32 trực tuyến';
    }
  }
}

// --- 6. GỌI API STATUS TỪ ESP32 HOẶC CLOUD ---
async function fetchDeviceStatus() {
  const seq = ++latestStatusSeq;
  const statusUrl = `${apiBaseUrl}/api/status?_t=${Date.now()}`;
  try {
    const res = await fetch(statusUrl, { method: 'GET', cache: 'no-store' });
    if (!res.ok) throw new Error("HTTP error " + res.status);
    const data = await res.json();
    if (seq !== latestStatusSeq) return;

    if (data && data.isOnline) {
      // Khi ESP32 trực tuyến: nhận diện ngay lập tức và dùng 100% dữ liệu thật từ phần cứng
      isEsp32Online = true;
      lastGoodOnlineAt = Date.now();

      if (previousOnlineStatus === false || previousOnlineStatus === null) {
        addLogEntry("Phần cứng ESP32 đã kết nối", data.currentWifi || "WiFi Sa Bàn", "badge-success", "🟢 Thiết bị trực tuyến - Nhận dữ liệu thực 100%");
      }
      previousOnlineStatus = true;
      updateHardwareControlsState(true);
      renderRealData(data);
    } else if (
      data &&
      !data.isOnline &&
      !data.lastUpdated &&
      previousOnlineStatus === true &&
      (Date.now() - lastGoodOnlineAt < 10000)
    ) {
      // Bỏ qua 1 nhịp cold-start container rỗng (lastUpdated=null) của Vercel Serverless trong 10s gần nhất
      // để Web không bị chớp "Mất kết nối -> Trực tuyến lại trong 1 giây"
      return;
    } else {
      isEsp32Online = false;
      if (previousOnlineStatus === true) {
        addLogEntry("Mất kết nối ESP32", "Ngoại tuyến", "badge-warning", "⚠️ Mất tín hiệu heartbeat từ vi điều khiển");
      }
      previousOnlineStatus = false;
      renderStaticIdleState();
    }
  } catch (err) {
    if (seq !== latestStatusSeq) return;
    isEsp32Online = false;
    if (previousOnlineStatus === true) {
      addLogEntry("Mất kết nối ESP32", "Ngoại tuyến", "badge-warning", "⚠️ Không thể kết nối máy chủ trạng thái");
    }
    previousOnlineStatus = false;
    renderStaticIdleState();
  }
}

// Hiển thị trạng thái tĩnh khi chưa kết nối phần cứng ESP32 (Không tự nhảy số ảo)
function renderStaticIdleState() {
  updateLiveBadge(false);
  currentAlertLevel = 0;

  document.getElementById('valConnectionStatus').className = "badge badge-warning";
  document.getElementById('valConnectionStatus').innerText = "Chờ kết nối ESP32";

  document.getElementById('valCurrentWifi').innerText = "Chưa kết nối";
  document.getElementById('valCurrentWifi').style.color = "var(--text-muted)";
  document.getElementById('settingsWifiStatus').innerText = "Chưa kết nối ESP32";

  document.getElementById('valSoundNoise').innerHTML = `-- <small>dB</small>`;
  document.getElementById('valSoundStatus').innerText = "Đang chờ tín hiệu...";
  document.getElementById('valSoundStatus').style.color = "var(--text-muted)";
  document.getElementById('barSound').style.width = "0%";
  document.getElementById('barSound').style.backgroundColor = "var(--success)";

  document.getElementById('valSmokeRaw').innerHTML = `-- <small>ADC</small>`;
  document.getElementById('valSmokeStatus').innerText = "Đang chờ tín hiệu...";
  document.getElementById('valSmokeStatus').style.color = "var(--text-muted)";
  document.getElementById('barSmoke').style.width = "0%";
  document.getElementById('barSmoke').style.backgroundColor = "var(--success)";

  document.getElementById('valStayTime').innerHTML = `00:00 <small id="valStayLimit">/ ${configuredStayTimeoutMin}p</small>`;
  document.getElementById('valStayStatus').innerText = "Chưa có người";
  document.getElementById('valStayStatus').style.color = "var(--text-muted)";
  document.getElementById('barStayTime').style.width = "0%";
  document.getElementById('barStayTime').style.backgroundColor = "var(--success)";

  document.getElementById('valOccupancy').innerHTML = `0 <small>học sinh</small>`;
  document.getElementById('valPresence').innerText = "PIR: Khu vực WC trống";
  document.getElementById('valPresence').style.color = "var(--text-muted)";
  document.getElementById('barOccupancy').style.width = "0%";
  document.getElementById('barOccupancy').style.backgroundColor = "var(--primary)";

  const emergencyBanner = document.getElementById('emergencyBanner');
  if (emergencyBanner) emergencyBanner.classList.remove('show');

  updateHardwareControlsState(false);
  updateDynamicThresholdLabels();
  renderSecurityStatus(0, false, null);
}

// Cập nhật dữ liệu thật nhận từ ESP32
function renderRealData(data) {
  const isOnline = Boolean(data.isOnline);
  updateLiveBadge(isOnline);
  updateHardwareControlsState(isOnline);

  if (isOnline) {
    document.getElementById('valConnectionStatus').className = "badge badge-success";
    document.getElementById('valConnectionStatus').innerText = "🟢 Trực tuyến";
  } else {
    document.getElementById('valConnectionStatus').className = "badge badge-warning";
    document.getElementById('valConnectionStatus').innerText = "Chờ kết nối ESP32";
  }

  const rawAlertLevel = Number(data.alertLevel ?? 0);
  if (rawAlertLevel === 0) {
    pendingResetUntil = 0;
  }
  currentAlertLevel = (pendingResetUntil > Date.now()) ? 0 : rawAlertLevel;

  if (pendingLogicSettings) {
    const hasStay = data.stayTimeoutSetting !== undefined && data.stayTimeoutSetting !== null;
    const hasOcc = data.maxOccupancySetting !== undefined && data.maxOccupancySetting !== null;

    const stayMatches = hasStay && Number(data.stayTimeoutSetting) === pendingLogicSettings.stayTimeout;
    const occMatches = !hasOcc || Number(data.maxOccupancySetting) === pendingLogicSettings.maxOccupancy;

    if (stayMatches && occMatches) {
      pendingLogicSettings = null;
      addLogEntry("✅ ESP32 đã xác nhận cấu hình", `Tụ tập: ≥${data.maxOccupancySetting ?? configuredMaxOccupancy} học sinh | Thời gian: ${data.stayTimeoutSetting} phút`, "badge-success", "Đồng bộ NVS thành công");
    } else if (Date.now() > pendingLogicSettings.expiresAt) {
      pendingLogicSettings = null;
      addLogEntry("⚠️ Hết thời gian chờ đồng bộ cấu hình", "Đọc lại giá trị hiện hành từ ESP32", "badge-warning", "Vui lòng kiểm tra kết nối phần cứng");
    }
  }

  configuredStayTimeoutMin = pendingLogicSettings
    ? pendingLogicSettings.stayTimeout
    : Number(data.stayTimeoutSetting ?? configuredStayTimeoutMin ?? 10);
  configuredMaxOccupancy = pendingLogicSettings
    ? pendingLogicSettings.maxOccupancy
    : Number(data.maxOccupancySetting ?? configuredMaxOccupancy ?? 3);

  updateDynamicThresholdLabels();

  currentConnectedWifi = data.currentWifi || (isOnline ? "WiFi Sa Bàn" : "Chưa kết nối");
  document.getElementById('valCurrentWifi').innerText = currentConnectedWifi;
  document.getElementById('valCurrentWifi').style.color = isOnline ? "var(--primary)" : "var(--text-muted)";
  document.getElementById('settingsWifiStatus').innerText = currentConnectedWifi;

  // Tự động đồng bộ 2 thanh trượt (Số người tụ tập & Thời gian cảnh báo) theo giá trị thực lưu trong Flash ESP32
  if (!isUserEditingSettings && !isSavingLogicSettings && !pendingLogicSettings) {
    if (data.maxOccupancySetting !== undefined && data.maxOccupancySetting !== null) {
      const elOcc = document.getElementById('inputMaxOccupancy');
      const lblOcc = document.getElementById('lblMaxOccupancy');
      if (elOcc) elOcc.value = data.maxOccupancySetting;
      if (lblOcc) lblOcc.innerText = data.maxOccupancySetting + ' học sinh';
    }
    if (data.stayTimeoutSetting !== undefined && data.stayTimeoutSetting !== null) {
      const elStay = document.getElementById('inputStayTimeout');
      const lblStay = document.getElementById('lblStayTimeout');
      if (elStay) elStay.value = data.stayTimeoutSetting;
      if (lblStay) lblStay.innerText = data.stayTimeoutSetting + ' phút';
    }
  }

  // 1. Cảm biến âm thanh KY-038 (Tự động phát hiện la hét / vỗ tay và tự hạ về bình thường khi yên tĩnh)
  const soundDb = Number(data.soundNoise ?? 0);
  document.getElementById('valSoundNoise').innerHTML = `${soundDb} <small>dB</small>`;
  const barSound = document.getElementById('barSound');
  const valSoundStatus = document.getElementById('valSoundStatus');
  barSound.style.width = Math.min(100, (soundDb / 100) * 100) + '%';

  if (soundDb > 75 || currentAlertLevel === 2) {
    barSound.style.backgroundColor = 'var(--danger)';
    valSoundStatus.innerText = '🚨 BÁO ĐỘNG: La hét / bạo lực!';
    valSoundStatus.style.color = 'var(--danger)';
  } else {
    barSound.style.backgroundColor = 'var(--success)';
    valSoundStatus.innerText = 'Môi trường yên tĩnh bình thường';
    valSoundStatus.style.color = 'var(--text-muted)';
  }

  // 2. Cảm biến khói MQ-2 (Tự động hiệu chuẩn nền & tự động phát hiện khói)
  const smoke = Number(data.smokeRaw ?? 0);
  document.getElementById('valSmokeRaw').innerHTML = `${smoke} <small>ADC</small>`;
  const barSmoke = document.getElementById('barSmoke');
  const valSmokeStatus = document.getElementById('valSmokeStatus');
  barSmoke.style.width = Math.min(100, (smoke / 4095) * 100 * 2) + '%';

  const hasMq2CalibrationFlag = data.mq2Ready !== undefined && data.mq2Ready !== null;
  const warmupRem = Number(data.mq2WarmupRemainSec ?? 0);
  if (hasMq2CalibrationFlag && data.mq2Ready === false && currentAlertLevel !== 1) {
    barSmoke.style.backgroundColor = 'var(--warning)';
    valSmokeStatus.innerText = warmupRem > 0
      ? `🔥 Đang làm nóng MQ-2 (còn ${warmupRem}s)...`
      : '🔥 Đang lấy mẫu nền MQ-2 (chống báo giả)...';
    valSmokeStatus.style.color = 'var(--warning-dark)';
  } else if (currentAlertLevel === 1 || (!hasMq2CalibrationFlag && smoke > 1800)) {
    barSmoke.style.backgroundColor = 'var(--danger)';
    valSmokeStatus.innerText = '⚠️ Phát hiện khói thuốc / vape bất thường!';
    valSmokeStatus.style.color = 'var(--danger)';
  } else {
    barSmoke.style.backgroundColor = 'var(--success)';
    const baseNum = Number(data.mq2Baseline ?? 0);
    valSmokeStatus.innerText = (hasMq2CalibrationFlag && baseNum > 0)
      ? `Không khí sạch ổn định (Nền: ${baseNum} ADC)`
      : 'Không có khói thuốc lá';
    valSmokeStatus.style.color = 'var(--text-muted)';
  }

  // 3 & 4. Đồng bộ logic Hiện diện (Cảm biến thân nhiệt PIR) + Số học sinh (Cảm biến cửa IR) + Thời gian ở trong WC
  const rawOcc = Math.max(0, Number(data.occupancy ?? 0));
  const rawPresence = Boolean(data.presence ?? false);
  // Chỉ coi là đang có người hiện diện và đếm thời gian khi PIR báo có người HOẶC đang có cảnh báo quá giờ/tụ tập
  const hasPersonInside = (rawPresence && rawOcc > 0) || (rawPresence && data.stayMinutes > 0) || currentAlertLevel === 4;
  const occ = hasPersonInside ? Math.max(1, rawOcc) : (currentAlertLevel === 3 ? rawOcc : 0);
  const presence = hasPersonInside;

  const stayMins = hasPersonInside ? Number(data.stayMinutes ?? 0) : 0;
  const hasStaySeconds = data.staySeconds !== undefined && data.staySeconds !== null;
  const totalStaySec = hasPersonInside
    ? (hasStaySeconds ? Math.max(0, Math.floor(Number(data.staySeconds))) : stayMins * 60)
    : 0;
  const dispMins = Math.floor(totalStaySec / 60);
  const dispSecs = totalStaySec % 60;
  const timeFormatted = `${String(dispMins).padStart(2, '0')}:${String(dispSecs).padStart(2, '0')}`;
  document.getElementById('valStayTime').innerHTML = `${timeFormatted} <small id="valStayLimit">/ ${configuredStayTimeoutMin}p</small>`;
  const barStay = document.getElementById('barStayTime');
  const valStayStatus = document.getElementById('valStayStatus');

  const percentStay = hasPersonInside
    ? Math.min(100, (totalStaySec / Math.max(60, configuredStayTimeoutMin * 60)) * 100)
    : 0;
  barStay.style.width = percentStay + '%';

  if ((hasPersonInside && stayMins >= configuredStayTimeoutMin) || currentAlertLevel === 4) {
    barStay.style.backgroundColor = 'var(--danger)';
    valStayStatus.innerText = `⚠️ Ở quá ${configuredStayTimeoutMin}p (Cần kiểm tra)`;
    valStayStatus.style.color = 'var(--danger)';
  } else if (hasPersonInside) {
    barStay.style.backgroundColor = 'var(--primary)';
    valStayStatus.innerText = `🟢 Có hiện diện • Đang đếm giờ (${dispMins}p ${String(dispSecs).padStart(2, '0')}s)`;
    valStayStatus.style.color = 'var(--primary)';
  } else {
    barStay.style.backgroundColor = 'var(--success)';
    valStayStatus.innerText = "Chưa có người (Không đếm giờ)";
    valStayStatus.style.color = 'var(--text-muted)';
  }

  // 4. Hiện diện (Thân nhiệt PIR) & Số học sinh (Cửa IR)
  const barOccupancy = document.getElementById('barOccupancy');
  const valPresence = document.getElementById('valPresence');
  document.getElementById('valOccupancy').innerHTML = `${occ} <small>học sinh</small>`;

  if (currentAlertLevel === 3 || (occ >= configuredMaxOccupancy && presence)) {
    barOccupancy.style.backgroundColor = 'var(--warning)';
    barOccupancy.style.width = '100%';
    valPresence.innerText = `⚠️ Tụ tập đông người (${occ}/${configuredMaxOccupancy} học sinh)`;
    valPresence.style.color = 'var(--warning-dark)';
  } else if (presence && occ > 0) {
    barOccupancy.style.backgroundColor = 'var(--success)';
    barOccupancy.style.width = Math.min(100, (occ / Math.max(1, configuredMaxOccupancy)) * 100) + '%';
    valPresence.innerText = `🟢 PIR: Có người • Cửa IR: ${occ} HS (Báo tụ tập: ≥${configuredMaxOccupancy})`;
    valPresence.style.color = 'var(--success-dark)';
  } else {
    barOccupancy.style.backgroundColor = 'var(--primary)';
    barOccupancy.style.width = '0%';
    valPresence.innerText = '⚪ PIR: Khu vực WC trống • Cửa IR: 0 HS';
    valPresence.style.color = 'var(--text-muted)';
  }

  renderEmergencyBanner(currentAlertLevel);
  renderSecurityStatus(currentAlertLevel, isOnline, data);
}

function updateLiveBadge(isLive, customText) {
  const badge = document.getElementById('headerBadgeLive');
  const dot = document.getElementById('headerPulseDot');
  const text = document.getElementById('headerLiveText');

  if (isLive) {
    badge.className = 'badge-live online';
    dot.className = 'pulse-dot online';
    text.innerText = customText || 'TRỰC TUYẾN';
  } else {
    badge.className = 'badge-live offline';
    dot.className = 'pulse-dot offline';
    text.innerText = 'CHỜ ESP32';
  }
}

function renderEmergencyBanner(level) {
  const banner = document.getElementById('emergencyBanner');
  const bannerIcon = document.getElementById('emergencyBannerIcon');
  const bannerText = document.getElementById('emergencyBannerText');
  if (!banner) return;

  if (level === 2) {
    banner.classList.add('show');
    if (bannerIcon) bannerIcon.innerText = '🚨';
    if (bannerText) bannerText.innerText = '🚨 BÁO ĐỘNG BẠO LỰC / XÔ XÁT: Phát hiện la hét trong WC!';
  } else if (level === 1) {
    banner.classList.add('show');
    if (bannerIcon) bannerIcon.innerText = '🚬';
    if (bannerText) bannerText.innerText = '🚬 CẢNH BÁO HÚT THUỐC: Phát hiện khói thuốc / vape!';
  } else if (level === 3) {
    banner.classList.add('show');
    if (bannerIcon) bannerIcon.innerText = '👥';
    if (bannerText) bannerText.innerText = '👥 CẢNH BÁO TỤ TẬP ĐÔNG NGƯỜI: Phát hiện số lượng học sinh vượt ngưỡng trong WC!';
  } else if (level === 4) {
    banner.classList.add('show');
    if (bannerIcon) bannerIcon.innerText = '⏱️';
    if (bannerText) bannerText.innerText = `⚠️ CẢNH BÁO: Học sinh ở trong WC quá ${configuredStayTimeoutMin} phút!`;
  } else {
    banner.classList.remove('show');
  }
}

function renderSecurityStatus(level, isOnline, data) {
  const card = document.getElementById('securityAlertSummary');
  const icon = document.getElementById('securityStatusIcon');
  const title = document.getElementById('securityStatusText');
  const desc = document.getElementById('securityStatusDetail');
  const tag = document.getElementById('securityStatusTag');
  const btnCancel = document.getElementById('btnSecurityCancelAlert');
  if (!card) return;
  if (btnCancel) {
    btnCancel.style.display = (isOnline && level > 0) ? 'inline-flex' : 'none';
  }

  if (!isOnline) {
    card.className = "security-status-card status-safe";
    if (icon) icon.innerText = "⏳";
    if (title) title.innerText = "ĐANG CHỜ TÍN HIỆU TỪ SA BÀN ESP32...";
    if (desc) desc.innerText = "Hệ thống đang sẵn sàng. Khi ESP32 bật nguồn và kết nối WiFi, dữ liệu âm thanh và khói sẽ hiển thị tại đây.";
    if (tag) {
      tag.className = "badge badge-warning";
      tag.innerText = "CHỜ ESP32";
    }
    return;
  }

  if (level === 2) {
    // Bạo lực / Cãi vã / La hét
    card.className = "security-status-card status-danger";
    if (icon) icon.innerText = "🚨";
    if (title) title.innerText = "🚨 BÁO ĐỘNG ĐỎ: PHÁT HIỆN DẤU HIỆU CÃI VÃ / BẠO LỰC!";
    if (desc) desc.innerText = "Cảm biến âm thanh KY-038 ghi nhận tiếng la hét dồn dập >85dB. Còi răn đe tại chỗ đã kích hoạt!";
    if (tag) {
      tag.className = "badge-status-danger";
      tag.innerText = "NGUY CƠ BẠO LỰC";
    }
  } else if (level === 1) {
    // Khói thuốc lá / Vape
    card.className = "security-status-card status-warning";
    if (icon) icon.innerText = "🚬";
    if (title) title.innerText = "🚬 CẢNH BÁO: PHÁT HIỆN KHÓI THUỐC LÁ / VAPE!";
    if (desc) desc.innerText = "Cảm biến khói MQ-2 ghi nhận nồng độ khói vượt ngưỡng quy định. Đèn cảnh báo tại cửa đã kích hoạt!";
    if (tag) {
      tag.className = "badge-status-warning";
      tag.innerText = "KHÓI THUỐC LÁ";
    }
  } else if (level === 3) {
    // Tụ tập đông người bất thường
    const occCount = Number(data?.occupancy ?? 0);
    card.className = "security-status-card status-warning";
    if (icon) icon.innerText = "👥";
    if (title) title.innerText = "⚠️ CẢNH BÁO: TỤ TẬP ĐÔNG NGƯỜI BẤT THƯỜNG TRONG WC!";
    if (desc) desc.innerText = `Cảm biến cửa IR ghi nhận ${occCount} học sinh đang tập trung trong khu vực WC. Đề nghị giám thị kiểm tra để ngăn ngừa nguy cơ xô xát.`;
    if (tag) {
      tag.className = "badge-status-warning";
      tag.innerText = "TỤ TẬP ĐÔNG NGƯỜI";
    }
  } else if (level === 4) {
    // Ở quá giờ quy định
    card.className = "security-status-card status-warning";
    if (icon) icon.innerText = "⏱️";
    if (title) title.innerText = "⚠️ CẢNH BÁO: HỌC SINH Ở TRONG WC QUÁ THỜI GIAN QUY ĐỊNH!";
    if (desc) desc.innerText = `Cảm biến PIR ghi nhận học sinh ở trong WC vượt quá ${configuredStayTimeoutMin} phút. Cần giám thị hoặc bảo vệ kiểm tra hỗ trợ.`;
    if (tag) {
      tag.className = "badge-status-warning";
      tag.innerText = "Ở QUÁ GIỜ";
    }
  } else {
    // Bình thường / An toàn
    card.className = "security-status-card status-safe";
    if (icon) icon.innerText = "🛡️";
    if (title) title.innerText = "🟢 AN TOÀN: KHÔNG CÓ DẤU HIỆU BẠO LỰC HOẶC KHÓI THUỐC";
    if (desc) desc.innerText = "Âm thanh môi trường ổn định (<60dB), không có khói thuốc lá, thời gian ở trong WC trong giới hạn an toàn.";
    if (tag) {
      tag.className = "badge-status-safe";
      tag.innerText = "AN TOÀN 100%";
    }
  }
}

// Hàm dùng chung gửi lệnh POST xuống /api/status và kiểm tra res.ok + success
async function postStatusCommand(command, payload = null, extraFields = {}) {
  const controlUrl = `${apiBaseUrl}/api/status`;
  const bodyObj = {
    command,
    deviceId: 'RESTROOM_WC1_KHKT',
    ...(payload !== null ? { payload } : {}),
    ...extraFields
  };

  const res = await fetch(controlUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyObj)
  });

  let data = null;
  try {
    data = await res.json();
  } catch (_err) {
    data = null;
  }

  if (!res.ok || (data && data.success === false)) {
    throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
  }
  return data;
}

// Hàm gửi lệnh điều khiển xuống mạch phần cứng ESP32 qua Cloud
async function sendHardwareCommand(cmd) {
  try {
    await postStatusCommand(cmd);
    return true;
  } catch (err) {
    addLogEntry("❌ Lỗi gửi lệnh phần cứng", cmd, "badge-danger", err.message);
    return false;
  }
}

// BỘ KIỂM TRA TÍN HIỆU PHẦN CỨNG SA BÀN THỰC TẾ (KHÔNG GIẢ LẬP)
window.triggerHardwareTest = async function(cmd) {
  if (!isEsp32Online) {
    addLogEntry("⚠️ ESP32 đang ngoại tuyến", "Từ chối gửi lệnh", "badge-warning", "Vui lòng bật nguồn sa bàn trước khi kiểm tra");
    return false;
  }

  const ok = await sendHardwareCommand(cmd);
  if (!ok) return false;

  if (cmd === 'SIREN') {
    addLogEntry("🚨 Lệnh kiểm tra: Báo động bạo lực", "Gửi xuống ESP32", "badge-danger", "Đã kích hoạt còi răn đe & đèn chớp sa bàn");
  } else if (cmd === 'SMOKE') {
    addLogEntry("🚬 Lệnh kiểm tra: Cảnh báo khói", "Gửi xuống ESP32", "badge-warning", "Đã kích hoạt cảnh báo khói thuốc sa bàn");
  } else if (cmd === 'OVERTIME') {
    addLogEntry(`⏱️ Lệnh kiểm tra: Ở quá ${configuredStayTimeoutMin} phút`, "Gửi xuống ESP32", "badge-warning", "Đã kích hoạt chuông nhắc nhở quá giờ sa bàn");
  } else if (cmd === 'RESET') {
    addLogEntry("🟢 Khôi phục an toàn", "Gửi xuống ESP32", "badge-success", "Đã đặt lại trạng thái bình thường cho phần cứng");
  }

  setTimeout(fetchDeviceStatus, 500);
  return true;
};

setInterval(fetchDeviceStatus, 1000);
fetchDeviceStatus();

// --- 7. CÀI ĐẶT CẢNH BÁO TỤ TẬP & THỜI GIAN ---
async function saveWebSettings(e) {
  e.preventDefault();
  const inputOcc = document.getElementById('inputMaxOccupancy');
  const inputStay = document.getElementById('inputStayTimeout');
  const maxOccupancy = inputOcc ? parseInt(inputOcc.value, 10) : configuredMaxOccupancy;
  const stayTimeout = inputStay ? parseInt(inputStay.value, 10) : configuredStayTimeoutMin;

  isSavingLogicSettings = true;
  try {
    await postStatusCommand('SET_LOGIC', {
      maxOccupancy,
      stayTimeout
    });

    configuredMaxOccupancy = maxOccupancy;
    configuredStayTimeoutMin = stayTimeout;

    if (inputOcc) inputOcc.value = String(maxOccupancy);
    if (inputStay) inputStay.value = String(stayTimeout);
    const lblOcc = document.getElementById('lblMaxOccupancy');
    if (lblOcc) lblOcc.innerText = maxOccupancy + ' học sinh';
    const lblStay = document.getElementById('lblStayTimeout');
    if (lblStay) lblStay.innerText = stayTimeout + ' phút';

    updateDynamicThresholdLabels();

    addLogEntry("⚙️ Cập nhật cấu hình", `Tụ tập: ≥${maxOccupancy} học sinh | Thời gian: ${stayTimeout} phút`, "badge-info", "Đã gửi xuống ESP32");
    alert(`✅ ĐÃ LƯU CẤU HÌNH THÀNH CÔNG!\n\n• Số người tụ tập cảnh báo: từ ${maxOccupancy} học sinh trở lên\n• Thời gian cảnh báo: ${stayTimeout} phút\n\nCấu hình đã được đồng bộ xuống thiết bị ESP32!`);

    // Bắt đầu cửa sổ chờ 20s SAU khi đóng alert() để thanh trượt không bị giá trị cũ ghi đè trước khi ESP32 phản hồi
    pendingLogicSettings = {
      maxOccupancy,
      stayTimeout,
      expiresAt: Date.now() + 20000
    };
  } catch (err) {
    addLogEntry("❌ Lỗi lưu cấu hình", `Tụ tập: ≥${maxOccupancy} HS | Thời gian: ${stayTimeout}p`, "badge-danger", err.message);
    alert("❌ Lưu cấu hình thất bại: " + err.message);
    return;
  } finally {
    isSavingLogicSettings = false;
  }

  fetchDeviceStatus();
}

// --- 8. ĐẶT LẠI WIFI THIẾT BỊ (RESET WIFI ESP32) ---
async function triggerResetWiFi() {
  const confirmMsg =
    "⚠️ BẠN CÓ CHẮC MUỐN ĐẶT LẠI WIFI CỦA THIẾT BỊ ESP32?\n\n" +
    "1. ESP32 sẽ xóa mật khẩu WiFi cũ đã lưu trong bộ nhớ Flash.\n" +
    "2. ESP32 tự khởi động lại và phát ra điểm phát WiFi: 'KHKT-SmartRestroom-Setup'.\n" +
    "3. Thầy/Cô dùng điện thoại kết nối vào WiFi đó để cài đặt mạng mới.\n\n" +
    "Nhấn OK để thực hiện ngay!";

  if (!confirm(confirmMsg)) return;

  try {
    await postStatusCommand('RESET_WIFI');
  } catch (err) {
    addLogEntry("❌ Lỗi đặt lại WiFi", "RESET_WIFI", "badge-danger", err.message);
    alert("❌ Gửi lệnh đặt lại WiFi thất bại: " + err.message);
    return;
  }

  addLogEntry("🔄 Đặt lại WiFi", "Gửi lệnh RESET_WIFI", "badge-warning", "ESP32 đang mở AP 192.168.4.1");
  alert("📡 ĐÃ GỬI LỆNH ĐẶT LẠI WIFI THÀNH CÔNG!\n\nThiết bị ESP32 đang xóa cấu hình WiFi cũ và tự phát WiFi: 'KHKT-SmartRestroom-Setup' (Mật khẩu: 12345678).\n\nThầy/Cô hãy dùng điện thoại kết nối vào mạng WiFi này để chọn WiFi trường học mới nhé!");
}

async function triggerRebootESP() {
  if (!confirm("Khởi động lại vi điều khiển ESP32 từ xa?")) return;

  try {
    await postStatusCommand('REBOOT');
  } catch (err) {
    addLogEntry("❌ Lỗi khởi động lại", "REBOOT", "badge-danger", err.message);
    alert("❌ Gửi lệnh khởi động lại thất bại: " + err.message);
    return;
  }

  addLogEntry("🔁 Khởi động lại", "Gửi lệnh REBOOT", "badge-warning", "Đang khởi động lại CPU");
  alert("🔁 ĐÃ GỬI LỆNH!\n\nESP32 đang thực hiện khởi động lại hệ thống.");
}

// --- 9. PHÁT THANH KHẨN CẤP (SIREN / SMOKE / RESET) ---
async function sendQuickCommand(cmd) {
  if (cmd === 'RESET') {
    pendingResetUntil = Date.now() + 6000;
    currentAlertLevel = 0;
    renderEmergencyBanner(0);
    renderSecurityStatus(0, isEsp32Online, null);
  }
  try {
    await postStatusCommand(cmd);
  } catch (err) {
    if (cmd === 'RESET') pendingResetUntil = 0;
    addLogEntry("❌ Lỗi gửi lệnh " + cmd, "Thao tác thất bại", "badge-danger", err.message);
    alert("❌ Không thể gửi lệnh " + cmd + ": " + err.message);
    return;
  }

  if (cmd === 'SIREN') {
    addLogEntry("🚨 Hú còi răn đe bạo lực", "Lệnh từ Quản trị viên Web", "badge-danger", "Đã phát tới loa hộp 3020 4R 3W");
  } else if (cmd === 'SMOKE') {
    addLogEntry("🚬 Cảnh báo cấm hút thuốc", "Lệnh từ Quản trị viên Web", "badge-warning", "Đã phát tới loa hộp 3020 4R 3W");
  } else if (cmd === 'OVERTIME') {
    addLogEntry(`⏱️ Cảnh báo ở quá ${configuredStayTimeoutMin} phút`, "Lệnh từ Quản trị viên Web", "badge-warning", "Đã phát chuông nhắc nhở tới loa hộp 3020 4R 3W");
  } else if (cmd === 'RESET') {
    addLogEntry("✅ Hủy trạng thái báo động", "Lệnh từ Quản trị viên Web", "badge-success", "Khôi phục trạng thái an toàn");
  }

  fetchDeviceStatus();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function addLogEntry(action, detail, badgeClass, statusText) {
  const logsBody = document.getElementById('logsTableBody');
  const mobileLogs = document.getElementById('mobileLogsList');
  const now = new Date();
  const timeStr = `${now.toLocaleTimeString('vi-VN')} - ${now.toLocaleDateString('vi-VN')}`;
  const shortTime = now.toLocaleTimeString('vi-VN');

  const rawBadge = typeof badgeClass === 'string' ? badgeClass.trim() : '';
  const safeBadgeClass = /^[a-z0-9_-]+$/i.test(rawBadge) ? rawBadge : 'badge-info';
  const safeAction = escapeHtml(action);
  const safeDetail = escapeHtml(detail);
  const safeStatusText = escapeHtml(statusText);
  const safeTimeStr = escapeHtml(timeStr);
  const safeShortTime = escapeHtml(shortTime);

  // Thêm vào bảng Desktop
  if (logsBody) {
    const newRow = `
      <tr>
        <td>${safeTimeStr}</td>
        <td>Sa Bàn WC Thực Nghiệm</td>
        <td><span class="badge ${safeBadgeClass}">${safeAction}</span></td>
        <td>${safeDetail}</td>
        <td>${safeStatusText}</td>
      </tr>
    `;
    logsBody.insertAdjacentHTML('afterbegin', newRow);
  }

  // Thêm vào danh sách thẻ Mobile
  if (mobileLogs) {
    const newCard = `
      <div class="log-card-item">
        <div class="log-card-top">
          <span class="badge ${safeBadgeClass}">${safeAction}</span>
          <span class="log-card-time">${safeShortTime}</span>
        </div>
        <div class="log-card-detail">${safeDetail}</div>
        <div class="log-card-location">📍 ${safeStatusText}</div>
      </div>
    `;
    mobileLogs.insertAdjacentHTML('afterbegin', newCard);
  }
}

function clearActivityLogs() {
  const logsBody = document.getElementById('logsTableBody');
  const mobileLogs = document.getElementById('mobileLogsList');
  if (logsBody) {
    logsBody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align: center; color: var(--text-muted); padding: 14px;">
          Đã xóa lịch sử nhật ký
        </td>
      </tr>
    `;
  }
  if (mobileLogs) {
    mobileLogs.innerHTML = `
      <div class="log-card-item" style="text-align: center; color: var(--text-muted); padding: 14px;">
        Đã xóa lịch sử nhật ký
      </div>
    `;
  }
}

// --- 10. ĐÀM THOẠI TRỰC TIẾP PUSH-TO-TALK ---
function setupPttListeners() {
  const btn = document.getElementById('btnPtt');
  if (!btn) return;

  if (typeof window.PointerEvent === 'function') {
    btn.addEventListener('pointerdown', (e) => {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && e.pointerId !== undefined && typeof btn.setPointerCapture === 'function') {
        try {
          btn.setPointerCapture(e.pointerId);
        } catch (_err) { /* ignore capture failure */ }
      }
      startPTT(e);
    });
    btn.addEventListener('pointerup', (e) => stopPTT(e));
    btn.addEventListener('pointercancel', (e) => stopPTT(e));
    btn.addEventListener('lostpointercapture', (e) => stopPTT(e));
  } else {
    btn.addEventListener('touchstart', (e) => {
      lastTouchTimestamp = Date.now();
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      startPTT(e);
    }, { passive: false });
    btn.addEventListener('touchend', (e) => {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      stopPTT(e);
    });
    btn.addEventListener('touchcancel', (e) => stopPTT(e));
    btn.addEventListener('mousedown', (e) => {
      if (Date.now() - lastTouchTimestamp < 800) return;
      startPTT(e);
    });
    btn.addEventListener('mouseup', (e) => stopPTT(e));
    btn.addEventListener('mouseleave', (e) => stopPTT(e));
  }
}

function encodePcm8FromFloat32(chunks, inputSampleRate, targetSampleRate = PTT_TARGET_SAMPLE_RATE) {
  let totalLen = 0;
  for (let i = 0; i < chunks.length; i++) totalLen += chunks[i].length;
  if (totalLen === 0) return new Uint8Array(0);

  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], offset);
    offset += chunks[i].length;
  }

  const ratio = Math.max(1, inputSampleRate / targetSampleRate);
  const outLength = Math.min(
    PTT_MAX_DURATION_SEC * targetSampleRate,
    Math.floor(totalLen / ratio)
  );
  if (outLength <= 0) return new Uint8Array(0);

  // Downsample bằng trung bình khối (chống răng cưa) + tìm đỉnh âm lượng để khuếch đại tự động
  const downsampled = new Float32Array(outLength);
  let peak = 0;
  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(totalLen, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += merged[j];
    const val = sum / (end - start);
    downsampled[i] = val;
    const absVal = Math.abs(val);
    if (absVal > peak) peak = absVal;
  }

  // Tự động khuếch đại giọng nhỏ (tối đa x5) để loa 4Ω 3W phát rõ ràng
  const gain = peak > 0.015 ? Math.min(5.0, 0.92 / peak) : 1.0;
  const pcm8 = new Uint8Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const sample = Math.max(-1, Math.min(1, downsampled[i] * gain));
    pcm8[i] = Math.max(0, Math.min(255, Math.round((sample * 0.5 + 0.5) * 255)));
  }
  return pcm8;
}

function uint8ToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

function isMediaStreamLive(stream) {
  if (!stream || stream.active === false) return false;
  if (typeof stream.getAudioTracks !== 'function') return true;
  const tracks = stream.getAudioTracks();
  return tracks.length > 0 && tracks.some((t) => t.readyState === 'live' && t.enabled !== false && t.muted !== true);
}

function cleanupPttAudioNodes() {
  if (pttTimerInterval) {
    clearInterval(pttTimerInterval);
    pttTimerInterval = null;
  }
}

function teardownPttAudioGraph() {
  cleanupPttAudioNodes();
  try {
    if (pttProcessorNode) {
      pttProcessorNode.onaudioprocess = null;
      pttProcessorNode.disconnect();
    }
  } catch (_e) { /* ignore */ }
  try {
    if (pttSourceNode) pttSourceNode.disconnect();
  } catch (_e) { /* ignore */ }
  try {
    if (pttSilentGainNode) pttSilentGainNode.disconnect();
  } catch (_e) { /* ignore */ }
  try {
    if (mediaStream && typeof mediaStream.getTracks === 'function') {
      mediaStream.getTracks().forEach((t) => t.stop());
    }
  } catch (_e) { /* ignore */ }
  pttProcessorNode = null;
  pttSourceNode = null;
  pttSilentGainNode = null;
  analyser = null;
  mediaStream = null;
}

async function ensurePttAudioGraph(mySession) {
  if (!audioContext || audioContext.state === 'closed') {
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
  }
  // Xử lý cả trạng thái 'suspended' lẫn 'interrupted' trên iOS Safari / Telegram / Zalo WebView
  if (typeof audioContext.resume === 'function' && audioContext.state !== 'running') {
    await audioContext.resume();
  }

  // Nếu stream cũ đã chết/bị OS ngắt hoặc chưa tạo node -> dọn sạch rồi mở lại luồng mic mới
  const hasLiveGraph = isMediaStreamLive(mediaStream) && pttSourceNode && analyser &&
    (typeof audioContext.createScriptProcessor !== 'function' || pttProcessorNode);
  if (hasLiveGraph) {
    return true;
  }

  teardownPttAudioGraph();
  const acquiredStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  });

  if (!isPttActive || mySession !== pttSessionId) {
    if (acquiredStream && typeof acquiredStream.getTracks === 'function') {
      acquiredStream.getTracks().forEach((t) => t.stop());
    }
    return false;
  }

  mediaStream = acquiredStream;
  if (typeof mediaStream.getAudioTracks === 'function') {
    mediaStream.getAudioTracks().forEach((track) => {
      track.onended = () => {
        if (!isPttActive) teardownPttAudioGraph();
      };
    });
  }

  // Chỉ tạo MediaStreamSource + Analyser + ScriptProcessor 1 LẦN DUY NHẤT cho mỗi luồng mic sống
  // (Tránh lỗi iOS WebKit mất sóng & câm mic ở lượt bấm thứ 3 khi gọi createMediaStreamSource lặp lại!)
  const source = audioContext.createMediaStreamSource(mediaStream);
  pttSourceNode = source;
  analyser = audioContext.createAnalyser();
  analyser.fftSize = 64;
  source.connect(analyser);

  if (typeof audioContext.createScriptProcessor === 'function') {
    const srcRate = Number(audioContext.sampleRate) || 44100;
    const maxInputSamples = Math.ceil(srcRate * PTT_MAX_DURATION_SEC);
    pttProcessorNode = audioContext.createScriptProcessor(2048, 1, 1);
    pttProcessorNode.onaudioprocess = (ev) => {
      if (!isPttActive) return;
      const input = ev.inputBuffer.getChannelData(0);
      pttRecordedChunks.push(new Float32Array(input));
      pttRecordedSamples += input.length;
      if (pttRecordedSamples >= maxInputSamples) {
        stopPTT();
      }
    };
    source.connect(pttProcessorNode);
    if (typeof audioContext.createGain === 'function') {
      pttSilentGainNode = audioContext.createGain();
      pttSilentGainNode.gain.value = 0;
      pttProcessorNode.connect(pttSilentGainNode);
      pttSilentGainNode.connect(audioContext.destination);
    } else if (audioContext.destination) {
      pttProcessorNode.connect(audioContext.destination);
    }
  }
  return true;
}

async function startPTT() {
  if (isPttActive) return;
  isPttActive = true;
  const mySession = ++pttSessionId;
  pttRecordedChunks = [];
  pttRecordedSamples = 0;
  pttRecordStartMs = Date.now();

  const btn = document.getElementById('btnPtt');
  const label = document.getElementById('pttLabel');
  const hint = document.getElementById('pttHint');

  if (btn) btn.classList.add('active');
  if (label) label.innerText = 'ĐANG THU ÂM...';
  if (hint) hint.innerText = '🔴 Đang thu giọng nói (0.0s / 6s) — Thả tay để phát ra Loa 4Ω 3W';

  // Gửi tín hiệu chuông chú ý xuống ESP32 báo hiệu chuẩn bị có giọng nói giáo viên
  postStatusCommand('CHIME', null, { silentTelegram: true }).catch((err) => {
    console.warn("PTT CHIME error:", err.message);
  });

  try {
    const ready = await ensurePttAudioGraph(mySession);
    if (!ready || !isPttActive || mySession !== pttSessionId) return;

    pttRecordStartMs = Date.now();
    pttTimerInterval = setInterval(() => {
      if (!isPttActive || mySession !== pttSessionId) return;
      const sec = Math.min(PTT_MAX_DURATION_SEC, (Date.now() - pttRecordStartMs) / 1000);
      const hintEl = document.getElementById('pttHint');
      if (hintEl) {
        hintEl.innerText = `🔴 Đang thu giọng nói (${sec.toFixed(1)}s / ${PTT_MAX_DURATION_SEC}s) — Thả tay để phát ra Loa 4Ω 3W`;
      }
      if (sec >= PTT_MAX_DURATION_SEC) {
        stopPTT();
      }
    }, 150);

    drawVisualizer(mySession);
  } catch (_err) {
    if (!isPttActive || mySession !== pttSessionId) return;
    teardownPttAudioGraph();
    const canvas = document.getElementById('audioVisualizer');
    if (canvas && typeof canvas.getContext === 'function') {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    if (hint) {
      hint.innerText = 'Không truy cập được micro trình duyệt (đã gửi chuông chú ý CHIME tới loa ESP32)';
    }
  }
}

async function stopPTT() {
  if (!isPttActive) return;
  isPttActive = false;
  pttSessionId++;

  const capturedChunks = pttRecordedChunks;
  const capturedSamples = pttRecordedSamples;
  const inputRate = Number(audioContext?.sampleRate) || 44100;
  pttRecordedChunks = [];
  pttRecordedSamples = 0;
  cleanupPttAudioNodes();

  const btn = document.getElementById('btnPtt');
  const label = document.getElementById('pttLabel');
  const hint = document.getElementById('pttHint');

  if (btn) btn.classList.remove('active');
  if (label) label.innerText = 'NHẤN GIỮ ĐỂ NÓI';

  if (visualizerAnimationId) {
    cancelAnimationFrame(visualizerAnimationId);
    visualizerAnimationId = null;
  }
  const canvas = document.getElementById('audioVisualizer');
  if (canvas && typeof canvas.getContext === 'function') {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  const durationSec = capturedSamples / inputRate;
  if (capturedChunks.length > 0 && durationSec >= PTT_MIN_DURATION_SEC) {
    const pcm8 = encodePcm8FromFloat32(capturedChunks, inputRate, PTT_TARGET_SAMPLE_RATE);
    if (pcm8.length >= 400) {
      const durationMs = Math.round((pcm8.length / PTT_TARGET_SAMPLE_RATE) * 1000);
      const secText = (durationMs / 1000).toFixed(1);
      if (hint) hint.innerText = `📡 Đang truyền giọng nói (${secText}s) xuống loa ESP32...`;
      try {
        const audioBase64 = uint8ToBase64(pcm8);
        await postStatusCommand(
          'PLAY_VOICE',
          { sampleRate: PTT_TARGET_SAMPLE_RATE, durationMs },
          { audioBase64, sampleRate: PTT_TARGET_SAMPLE_RATE, durationMs, silentTelegram: true }
        );
        if (hint) hint.innerText = `✅ Đã phát giọng nói (${secText}s) tới Loa hộp 4Ω 3W (3020)!`;
        addLogEntry(
          "🎙️ Đàm thoại bộ đàm (PTT)",
          `Giọng nói ${secText}s (${Math.round(pcm8.length / 1024)} KB)`,
          "badge-info",
          "Đã truyền tới loa hộp 4Ω 3W (3020)"
        );
      } catch (err) {
        if (hint) hint.innerText = `❌ Gửi giọng nói lỗi: ${err.message}`;
        addLogEntry("❌ Lỗi truyền giọng nói PTT", err.message, "badge-danger", "Vui lòng thử lại");
      }
      return;
    }
  }

  const heldMs = Date.now() - pttRecordStartMs;
  if (heldMs > 600 && capturedSamples === 0) {
    // Tự phục hồi nếu trình duyệt di động tạm đóng luồng thu âm (tránh kẹt câm ở lượt kế tiếp)
    teardownPttAudioGraph();
  }

  if (hint) hint.innerText = 'Chạm & giữ nút tròn (>0.5s) để ghi âm & phát giọng nói';
}

function drawVisualizer(sessionId = pttSessionId) {
  if (visualizerAnimationId) {
    cancelAnimationFrame(visualizerAnimationId);
    visualizerAnimationId = null;
  }
  if (!isPttActive || sessionId !== pttSessionId) return;

  const canvas = document.getElementById('audioVisualizer');
  if (!canvas || !analyser) return;
  const ctx = canvas.getContext('2d');
  const bufferLength = analyser.frequencyBinCount;
  const dataArray = new Uint8Array(bufferLength);

  function renderFrame() {
    if (!isPttActive || sessionId !== pttSessionId) {
      visualizerAnimationId = null;
      return;
    }
    if (visualizerAnimationId) {
      cancelAnimationFrame(visualizerAnimationId);
      visualizerAnimationId = null;
    }
    analyser.getByteFrequencyData(dataArray);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const barWidth = (canvas.width / bufferLength) * 2;
    let x = 0;
    for (let i = 0; i < bufferLength; i++) {
      const barHeight = (dataArray[i] / 255) * canvas.height;
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(x, canvas.height - barHeight, barWidth - 2, barHeight);
      x += barWidth;
    }
    visualizerAnimationId = requestAnimationFrame(renderFrame);
  }
  renderFrame();
}

// Đăng ký toàn cục các hàm sự kiện giao diện
window.switchTab = switchTab;
window.handleLogout = handleLogout;
window.sendQuickCommand = sendQuickCommand;
window.saveWebSettings = saveWebSettings;
window.triggerResetWiFi = triggerResetWiFi;
window.triggerRebootESP = triggerRebootESP;
window.clearActivityLogs = clearActivityLogs;
window.startPTT = startPTT;
window.stopPTT = stopPTT;

// Khởi chạy khi DOM sẵn sàng
document.addEventListener('DOMContentLoaded', () => {
  setupSliderListeners();
  setupPttListeners();
  updateDynamicThresholdLabels();
  updateHardwareControlsState(isEsp32Online);
});

// Tự động giải phóng micro khi đóng trang hoặc chuyển ứng dụng để lần mở lại không bị treo track
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => {
    if (!isPttActive) teardownPttAudioGraph();
  });
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !isPttActive) {
      teardownPttAudioGraph();
    }
  });
}
