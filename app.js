// coroom - 회의실 예약 시스템
// Supabase 연동 정보는 DB.md 참고

const SUPABASE_URL = "https://tgejwrboltazcovqxoxh.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_uRbJqQMVtIidp075E6tv1Q_fCeTwCnP";

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

// 그리드 시간 범위: 09:00 ~ 19:00, 1시간 단위 (10개 슬롯)
const GRID_START_HOUR = 9;
const GRID_END_HOUR = 19;
const SLOT_COUNT = GRID_END_HOUR - GRID_START_HOUR; // 10

let rooms = []; // [{id,name,capacity,floor,equipment,note}]
let reservations = []; // 선택된 날짜의 confirmed 예약 목록 (raw rows, status 무관하게 받아온 뒤 confirmed만 사용)
let selectedDate = formatDateInput(new Date());
let realtimeChannel = null;

// ---------- 유틸 ----------
function formatDateInput(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDateDisplay(dateStr) {
  const [y, m, d] = dateStr.split("-");
  return `${y}년 ${Number(m)}월 ${Number(d)}일`;
}

function timeToMinutes(timeStr) {
  // "HH:MM:SS" or "HH:MM"
  const [h, m] = timeStr.split(":").map(Number);
  return h * 60 + m;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    toast.classList.add("hidden");
  }, 2600);
}

function generateReservationCode(dateStr) {
  const compact = dateStr.replace(/-/g, "");
  const rand = String(Math.floor(Math.random() * 900) + 100); // 100~999
  return `B${compact}${rand}`;
}

function isPastSlot(dateStr, hour) {
  const now = new Date();
  const slotDateTime = new Date(`${dateStr}T${pad2(hour)}:00:00`);
  return slotDateTime.getTime() <= now.getTime();
}

const NETWORK_TIMEOUT_MS = 4000;

// supabase-js는 네트워크 장애 시 내부적으로 여러 차례 재시도한 뒤에야 에러를 반환해
// 오프라인일 때 몇 초씩 걸릴 수 있다. 그래서 요청에 타임아웃을 씌워 캐시 폴백을 빠르게 태운다.
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

// ---------- 오프라인 캐시(localStorage) ----------
const LS_ROOMS_KEY = "coroom:rooms";
const LS_RESERVATIONS_PREFIX = "coroom:reservations:";

function saveCache(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    // 저장 실패(프라이빗 모드 등)는 무시 - 캐시는 best-effort
  }
}

function loadCache(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function setOfflineBannerVisible(visible) {
  const banner = document.getElementById("offline-banner");
  if (!banner) return;
  banner.classList.toggle("hidden", !visible);
}

// ---------- 데이터 로드 ----------
// 네트워크가 끊기면 supabase-js의 fetch가 {error}를 반환하지 않고 예외를 던질 수 있어
// 두 함수 모두 try/catch로 감싸 오프라인 캐시 폴백 경로를 항상 타도록 한다.
async function fetchRooms() {
  if (!navigator.onLine) {
    const cached = loadCache(LS_ROOMS_KEY);
    if (cached) {
      rooms = cached;
      setOfflineBannerVisible(true);
      return;
    }
  }
  try {
    const { data, error } = await withTimeout(
      supabaseClient.from("rooms").select("*").order("id", { ascending: true }),
      NETWORK_TIMEOUT_MS
    );
    if (error) throw error;
    rooms = data || [];
    saveCache(LS_ROOMS_KEY, rooms);
    setOfflineBannerVisible(false);
  } catch (err) {
    console.error("회의실 정보 조회 실패", err);
    const cached = loadCache(LS_ROOMS_KEY);
    if (cached) {
      rooms = cached;
      setOfflineBannerVisible(true);
    } else {
      showToast("회의실 정보를 불러오지 못했습니다.");
    }
  }
}

async function fetchReservations(dateStr) {
  if (!navigator.onLine) {
    const cached = loadCache(LS_RESERVATIONS_PREFIX + dateStr);
    if (cached) {
      reservations = cached;
      setOfflineBannerVisible(true);
      return;
    }
  }
  try {
    const { data, error } = await withTimeout(
      supabaseClient.from("reservations").select("*").eq("reservation_date", dateStr),
      NETWORK_TIMEOUT_MS
    );
    if (error) throw error;
    reservations = data || [];
    saveCache(LS_RESERVATIONS_PREFIX + dateStr, reservations);
    setOfflineBannerVisible(false);
  } catch (err) {
    console.error("예약 조회 실패", err);
    const cached = loadCache(LS_RESERVATIONS_PREFIX + dateStr);
    if (cached) {
      reservations = cached;
      setOfflineBannerVisible(true);
    } else {
      reservations = [];
      showToast("예약 현황을 불러오지 못했습니다.");
    }
  }
}

async function reloadAndRenderGrid() {
  await fetchReservations(selectedDate);
  renderGrid();
}

// ---------- 렌더링: 그리드 ----------
function renderGridHeader() {
  const headerRow = document.getElementById("grid-header-row");
  headerRow.innerHTML = '<th class="time-col-header">시간</th>';
  rooms.forEach((room) => {
    const th = document.createElement("th");
    th.className = "room-header";
    const noteBadge = room.note
      ? `<span class="room-badge" title="${escapeHtml(room.note)}">${escapeHtml(room.note)}</span>`
      : "";
    th.innerHTML = `
      <div class="room-name">${escapeHtml(room.name)}</div>
      <div class="room-meta">${room.capacity}명 · ${escapeHtml(room.floor)}</div>
      <div class="room-meta">${escapeHtml(room.equipment || "")}</div>
      ${noteBadge}
    `;
    headerRow.appendChild(th);
  });
}

function buildSlotOccupancy() {
  // roomId -> array(SLOT_COUNT) of reservation object or null
  const occupancy = {};
  rooms.forEach((room) => {
    occupancy[room.id] = new Array(SLOT_COUNT).fill(null);
  });

  const confirmed = reservations.filter((r) => r.status === "confirmed");
  confirmed.forEach((res) => {
    const startMin = timeToMinutes(res.start_time);
    const endMin = timeToMinutes(res.end_time);
    for (let idx = 0; idx < SLOT_COUNT; idx++) {
      const slotStartMin = (GRID_START_HOUR + idx) * 60;
      const slotEndMin = (GRID_START_HOUR + idx + 1) * 60;
      if (startMin < slotEndMin && endMin > slotStartMin) {
        if (occupancy[res.room_id]) {
          occupancy[res.room_id][idx] = res;
        }
      }
    }
  });
  return occupancy;
}

function renderGrid() {
  renderGridHeader();
  const body = document.getElementById("grid-body");
  body.innerHTML = "";

  const occupancy = buildSlotOccupancy();
  const remainingSpan = {}; // roomId -> remaining rows to skip
  rooms.forEach((room) => (remainingSpan[room.id] = 0));

  for (let idx = 0; idx < SLOT_COUNT; idx++) {
    const hour = GRID_START_HOUR + idx;
    const tr = document.createElement("tr");

    const timeTd = document.createElement("td");
    timeTd.className = "time-cell";
    timeTd.textContent = `${pad2(hour)}:00`;
    tr.appendChild(timeTd);

    rooms.forEach((room) => {
      if (remainingSpan[room.id] > 0) {
        remainingSpan[room.id] -= 1;
        return; // 이전 rowspan에 포함되어 셀을 그리지 않음
      }

      const res = occupancy[room.id][idx];
      const td = document.createElement("td");

      if (res) {
        // 연속으로 같은 예약이 이어지는 슬롯 수 계산 (rowspan)
        let span = 1;
        while (
          idx + span < SLOT_COUNT &&
          occupancy[room.id][idx + span] &&
          occupancy[room.id][idx + span].id === res.id
        ) {
          span += 1;
        }
        td.rowSpan = span;
        td.className = "slot-booked";
        td.innerHTML = `<span class="slot-title">${escapeHtml(res.title)}</span><span class="slot-dept">${escapeHtml(
          res.department
        )}</span>`;
        td.addEventListener("click", () => openDetailModal(res));
        remainingSpan[room.id] = span - 1;
      } else {
        const past = isPastSlot(selectedDate, hour);
        td.className = past ? "slot-empty slot-past" : "slot-empty";
        if (!past) {
          td.addEventListener("click", () => openBookingModal(room.id, hour));
        }
      }
      tr.appendChild(td);
    });

    body.appendChild(tr);
  }
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------- 렌더링: 회의실 안내 ----------
function renderRoomCards() {
  const container = document.getElementById("room-cards");
  container.innerHTML = "";
  rooms.forEach((room) => {
    const card = document.createElement("div");
    card.className = "room-card";
    card.innerHTML = `
      <h3>${escapeHtml(room.name)}</h3>
      <p>수용인원: ${room.capacity}명</p>
      <p>층: ${escapeHtml(room.floor)}</p>
      <p>보유장비: ${escapeHtml(room.equipment || "-")}</p>
      ${room.note ? `<div class="note">${escapeHtml(room.note)}</div>` : ""}
    `;
    container.appendChild(card);
  });
}

// ---------- 예약 생성 모달 ----------
function populateTimeSelects(selectedRoomId, defaultStartHour) {
  const startSelect = document.getElementById("form-start");
  const endSelect = document.getElementById("form-end");

  startSelect.innerHTML = "";
  for (let h = GRID_START_HOUR; h < GRID_END_HOUR; h++) {
    const opt = document.createElement("option");
    opt.value = `${pad2(h)}:00`;
    opt.textContent = `${pad2(h)}:00`;
    startSelect.appendChild(opt);
  }
  startSelect.value = `${pad2(defaultStartHour)}:00`;

  function refreshEndOptions() {
    const startHour = Number(startSelect.value.split(":")[0]);
    endSelect.innerHTML = "";
    for (let h = startHour + 1; h <= GRID_END_HOUR; h++) {
      const opt = document.createElement("option");
      opt.value = `${pad2(h)}:00`;
      opt.textContent = `${pad2(h)}:00`;
      endSelect.appendChild(opt);
    }
    // 기본 종료시간: 시작 + 1시간
    endSelect.value = `${pad2(Math.min(startHour + 1, GRID_END_HOUR))}:00`;
  }

  startSelect.onchange = refreshEndOptions;
  refreshEndOptions();
}

function updateRoomNoteBanner(roomId) {
  const banner = document.getElementById("room-note-banner");
  const room = rooms.find((r) => r.id === Number(roomId));
  if (room && room.note) {
    banner.textContent = `안내: ${room.note}`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }
}

function openBookingModal(roomId, startHour) {
  const roomSelect = document.getElementById("form-room");
  roomSelect.innerHTML = "";
  rooms.forEach((room) => {
    const opt = document.createElement("option");
    opt.value = room.id;
    opt.textContent = room.name;
    roomSelect.appendChild(opt);
  });
  roomSelect.value = roomId;
  roomSelect.onchange = () => updateRoomNoteBanner(roomSelect.value);
  updateRoomNoteBanner(roomId);

  document.getElementById("form-date").value = formatDateDisplay(selectedDate);
  populateTimeSelects(roomId, startHour);

  document.getElementById("form-title").value = "";
  document.getElementById("form-reserver").value = "";
  document.getElementById("form-department").value = "";
  hideFormError();

  document.getElementById("booking-modal").classList.remove("hidden");
}

function closeBookingModal() {
  document.getElementById("booking-modal").classList.add("hidden");
}

function showFormError(message) {
  const el = document.getElementById("form-error");
  el.textContent = message;
  el.classList.remove("hidden");
}

function hideFormError() {
  const el = document.getElementById("form-error");
  el.classList.add("hidden");
}

async function handleBookingSubmit(e) {
  e.preventDefault();
  hideFormError();

  const roomId = Number(document.getElementById("form-room").value);
  const startTime = document.getElementById("form-start").value;
  const endTime = document.getElementById("form-end").value;
  const title = document.getElementById("form-title").value.trim();
  const reserverName = document.getElementById("form-reserver").value.trim();
  const department = document.getElementById("form-department").value.trim();

  if (!title || !reserverName || !department) {
    showFormError("모든 항목을 입력해주세요.");
    return;
  }
  if (endTime <= startTime) {
    showFormError("종료 시간은 시작 시간 이후여야 합니다.");
    return;
  }
  const startHour = Number(startTime.split(":")[0]);
  if (isPastSlot(selectedDate, startHour)) {
    showFormError("과거 날짜/시간에는 예약할 수 없습니다.");
    return;
  }

  const submitBtn = e.target.querySelector('button[type="submit"]');
  submitBtn.disabled = true;

  const MAX_RETRY = 3;
  let attempt = 0;
  let lastError = null;

  while (attempt < MAX_RETRY) {
    attempt += 1;
    const reservationCode = generateReservationCode(selectedDate);
    const { error } = await supabaseClient.from("reservations").insert({
      reservation_code: reservationCode,
      room_id: roomId,
      reserver_name: reserverName,
      department: department,
      title: title,
      reservation_date: selectedDate,
      start_time: startTime,
      end_time: endTime,
      status: "confirmed",
    });

    if (!error) {
      lastError = null;
      break;
    }

    lastError = error;

    if (error.code === "23505") {
      // reservation_code 중복 - 코드 재생성 후 재시도
      continue;
    }
    // 그 외 에러(더블부킹 등)는 즉시 중단
    break;
  }

  submitBtn.disabled = false;

  if (lastError) {
    if (lastError.code === "23P01") {
      showFormError("이미 예약된 시간대입니다. 다른 시간을 선택해주세요.");
    } else if (lastError.code === "23505") {
      showFormError("예약 코드 생성에 실패했습니다. 다시 시도해주세요.");
    } else {
      console.error("예약 생성 실패", lastError);
      showFormError("예약 처리 중 오류가 발생했습니다. 다시 시도해주세요.");
    }
    return;
  }

  closeBookingModal();
  showToast("예약이 완료되었습니다.");
  await reloadAndRenderGrid();
}

// ---------- 예약 상세/취소 모달 ----------
let currentDetailReservation = null;

function openDetailModal(reservation) {
  currentDetailReservation = reservation;
  const room = rooms.find((r) => r.id === reservation.room_id);
  const content = document.getElementById("detail-content");
  content.innerHTML = `
    <dt>회의실</dt><dd>${escapeHtml(room ? room.name : reservation.room_id)}</dd>
    <dt>예약번호</dt><dd>${escapeHtml(reservation.reservation_code)}</dd>
    <dt>회의 제목</dt><dd>${escapeHtml(reservation.title)}</dd>
    <dt>날짜</dt><dd>${formatDateDisplay(reservation.reservation_date)}</dd>
    <dt>시간</dt><dd>${reservation.start_time.slice(0, 5)} ~ ${reservation.end_time.slice(0, 5)}</dd>
    <dt>예약자</dt><dd>${escapeHtml(reservation.reserver_name)}</dd>
    <dt>부서</dt><dd>${escapeHtml(reservation.department)}</dd>
  `;
  document.getElementById("detail-modal").classList.remove("hidden");
}

function closeDetailModal() {
  document.getElementById("detail-modal").classList.add("hidden");
  currentDetailReservation = null;
}

async function handleCancelReservation() {
  if (!currentDetailReservation) return;
  const ok = confirm("이 예약을 취소하시겠습니까?");
  if (!ok) return;

  const { error } = await supabaseClient
    .from("reservations")
    .update({ status: "cancelled" })
    .eq("id", currentDetailReservation.id);

  if (error) {
    console.error("예약 취소 실패", error);
    showToast("예약 취소에 실패했습니다.");
    return;
  }

  closeDetailModal();
  showToast("예약이 취소되었습니다.");
  await reloadAndRenderGrid();
}

// ---------- 날짜 네비게이션 ----------
function setSelectedDate(dateStr) {
  selectedDate = dateStr;
  document.getElementById("date-input").value = dateStr;
  reloadAndRenderGrid();
}

function shiftDate(days) {
  const [y, m, d] = selectedDate.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + days);
  setSelectedDate(formatDateInput(date));
}

// ---------- 탭 ----------
function setupTabs() {
  const tabButtons = document.querySelectorAll(".tab-btn");
  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      tabButtons.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });
}

// ---------- Realtime ----------
function subscribeRealtime() {
  realtimeChannel = supabaseClient
    .channel("reservations-changes")
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "reservations" },
      () => reloadAndRenderGrid()
    )
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "reservations" },
      () => reloadAndRenderGrid()
    )
    .subscribe();
}

// ---------- PWA: 서비스 워커 ----------
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch((err) => {
      console.error("서비스 워커 등록 실패", err);
    });
  });
}

// ---------- PWA: 온라인/오프라인 상태 ----------
function setupConnectivityListeners() {
  window.addEventListener("offline", () => setOfflineBannerVisible(true));
  window.addEventListener("online", () => {
    setOfflineBannerVisible(false);
    reloadAndRenderGrid();
  });
  if (!navigator.onLine) setOfflineBannerVisible(true);
}

// ---------- PWA: 홈 화면에 추가 안내 ----------
const INSTALL_DISMISSED_KEY = "coroom:install-dismissed";
let deferredInstallPrompt = null;

function isStandaloneDisplay() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true
  );
}

function isMobileUserAgent() {
  return /android|iphone|ipad|ipod/i.test(navigator.userAgent);
}

function isIOSUserAgent() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
}

function showInstallBanner(kind) {
  if (localStorage.getItem(INSTALL_DISMISSED_KEY) === "1") return;
  if (isStandaloneDisplay()) return;

  const banner = document.getElementById("install-banner");
  const desc = document.getElementById("install-banner-desc");
  const actionBtn = document.getElementById("install-action-btn");

  if (kind === "ios") {
    desc.textContent = "Safari 하단 공유 버튼(⬆︎)을 누른 뒤 '홈 화면에 추가'를 선택하세요.";
    actionBtn.classList.add("hidden");
  } else {
    desc.textContent = "앱처럼 빠르게 실행할 수 있어요.";
    actionBtn.classList.remove("hidden");
  }

  banner.classList.remove("hidden");
}

function dismissInstallBanner() {
  document.getElementById("install-banner").classList.add("hidden");
  localStorage.setItem(INSTALL_DISMISSED_KEY, "1");
}

function setupInstallBanner() {
  document.getElementById("install-dismiss-btn").addEventListener("click", dismissInstallBanner);
  document.getElementById("install-action-btn").addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    document.getElementById("install-banner").classList.add("hidden");
  });

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (isMobileUserAgent()) showInstallBanner("android");
  });

  if (isStandaloneDisplay()) return;
  if (isIOSUserAgent()) showInstallBanner("ios");
}

// ---------- 초기화 ----------
async function init() {
  setupTabs();
  registerServiceWorker();
  setupConnectivityListeners();
  setupInstallBanner();

  document.getElementById("date-input").value = selectedDate;
  document.getElementById("date-input").addEventListener("change", (e) => {
    if (e.target.value) setSelectedDate(e.target.value);
  });
  document.getElementById("prev-day-btn").addEventListener("click", () => shiftDate(-1));
  document.getElementById("next-day-btn").addEventListener("click", () => shiftDate(1));
  document.getElementById("today-btn").addEventListener("click", () =>
    setSelectedDate(formatDateInput(new Date()))
  );

  document.getElementById("booking-form").addEventListener("submit", handleBookingSubmit);
  document.getElementById("modal-cancel-btn").addEventListener("click", closeBookingModal);
  document.getElementById("booking-modal").addEventListener("click", (e) => {
    if (e.target.id === "booking-modal") closeBookingModal();
  });

  document.getElementById("detail-close-btn").addEventListener("click", closeDetailModal);
  document.getElementById("detail-cancel-btn").addEventListener("click", handleCancelReservation);
  document.getElementById("detail-modal").addEventListener("click", (e) => {
    if (e.target.id === "detail-modal") closeDetailModal();
  });

  await fetchRooms();
  renderRoomCards();
  await reloadAndRenderGrid();
  subscribeRealtime();
}

init();
