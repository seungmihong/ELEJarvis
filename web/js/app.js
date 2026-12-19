// 사용자 화면 (휴대폰)

const app = document.getElementById('app');
const PROFILE_KEY = 'elejarvis.profile';

const BUILDINGS = {
  연암관: { floors: 8, rooms: 10, roomFloors: [1, 8] },
  혜강관: { floors: 7, rooms: 11, roomFloors: [2, 7] },
};

// 배치도 핀 위치 (이미지 기준 %, N01호부터 순서대로)
const YEONAM_PINS = {
  first: [[13, 12], [60, 12], [77, 12], [41, 36], [52, 38], [61, 36], [69, 36], [77, 36], [69, 47], [80, 47]],
  upper: [[13, 21], [58, 21], [77, 21], [7, 77], [15, 77], [23, 77], [42, 77], [52, 77], [64, 77], [78, 77]],
};
const HYEGANG_PINS = [[13, 12], [33, 10], [39, 13], [51, 12], [62, 12], [80, 12], [86, 47], [86, 69], [39, 80], [37, 28], [13, 28]];
const ORIGIN_PIN = { 연암관: [31, 32], 혜강관: [62.5, 39.5] };

// 사용자에게 보여줄 진행 단계 (ROS2 12단계를 묶음)
const USER_STAGES = [
  { name: '접수', from: 1 },
  { name: '픽업 이동', from: 2 },
  { name: '택배 픽업', from: 4 },
  { name: '목적지 이동', from: 6 },
  { name: '전달', from: 7 },
  { name: '복귀', from: 10 },
  { name: '완료', from: 12 },
];

let profile = loadProfile();
let state = null;
let view = profile ? 'home' : 'setup';
let pickedFloor = profile ? Number(profile.room[0]) : 1;
let pickedRoom = profile ? profile.room : '';
let sheet = null;
let draft = {};
let lastFrame = null;
let lastFrameAt = 0;
let frameTimer = null;
let seenCompletedAt = null;

function loadProfile() {
  try {
    const p = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
    return p && typeof p.name === 'string' && Object.hasOwn(BUILDINGS, p.building) && normalizeRoom(p.room, p.building) ? p : null;
  } catch (e) {
    return null;
  }
}

function saveProfile(p) {
  profile = p;
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch (e) {
    // 저장 안 되면 이번 접속에서만 사용
  }
}

// '405', '405호' -> '405' (범위 밖이면 null)
function normalizeRoom(value, building) {
  const b = BUILDINGS[building];
  const digits = String(value || '').trim().replace(/호$/, '');
  if (!b || !/^\d{3}$/.test(digits)) return null;
  const floor = Number(digits[0]);
  const num = Number(digits.slice(1));
  if (floor < b.roomFloors[0] || floor > b.roomFloors[1] || num < 1 || num > b.rooms) return null;
  return digits;
}

function roomsOn(building, floor) {
  const b = BUILDINGS[building];
  if (floor < b.roomFloors[0] || floor > b.roomFloors[1]) return [];
  return Array.from({ length: b.rooms }, (_, i) => `${floor}${String(i + 1).padStart(2, '0')}`);
}

function roomRangeText(building) {
  return building === '혜강관' ? '201~211호부터 701~711호까지' : '101~110호부터 801~810호까지';
}

let pendingRequest = false;
const server = connectServer('user', onServerMessage, (ok) => {
  if (!ok) { pendingRequest = false; lastFrame = null; }
  render();
});

function onServerMessage(msg) {
  if (msg.type === 'state') {
    const prev = state;
    state = msg;
    showStateNotice(prev, msg);
    if (!sheet || sheet === 'confirm') render(); // 입력 중인 폼은 유지
  } else if (msg.type === 'camera_frame') {
    lastFrame = msg;
    lastFrameAt = Date.now();
    if (view === 'camera') drawFrame();
  } else if (msg.type === 'ack' && msg.ref === 'request_delivery') {
    pendingRequest = false;
    sheet = null;
    notify('배송이 접수되었어요.');
    navigate('home');
  } else if (msg.type === 'error') {
    if (msg.ref === 'request_delivery') { pendingRequest = false; render(); }
    notify(msg.message || '요청을 처리하지 못했어요');
  }
}

// 새 알림이 생기면 토스트로 보여줌
function showStateNotice(prev, next) {
  if (!prev || !next.notifications.length) return;
  const top = next.notifications[0];
  if (!prev.notifications.length || prev.notifications[0].id !== top.id) notify(top.text);
}

function navigate(next) {
  sheet = null;
  view = next;
  render();
  window.scrollTo(0, 0);
}

function backHeader(label, target) {
  return `<header class="header"><button class="icon-btn" data-view="${target || 'home'}" aria-label="뒤로">${icon('back')}</button><strong>${label}</strong></header>`;
}

// ----- 화면 -----

function setup() {
  const editing = !!profile;
  const p = profile || { name: '', building: '연암관', room: '' };
  return `<div class="screen auth">
    ${editing ? backHeader('내 정보') : ''}
    <div class="content">
      ${editing ? '<h1 class="form-title">내 정보</h1>' : `<div class="auth-logo"><img src="assets/robot-main.png" alt="ELEJarvis"><h1>ELEJarvis</h1><p>문 앞까지 이어지는 배송</p></div>`}
      <form id="profile-form" class="stack">
        <div class="field"><label for="name">이름</label><input id="name" name="name" value="${esc(p.name)}" maxlength="30" required></div>
        <div class="field"><label for="building">건물</label><select id="building" name="building">
          ${Object.keys(BUILDINGS).map((b) => `<option ${b === p.building ? 'selected' : ''}>${b}</option>`).join('')}
        </select></div>
        <div class="field"><label for="room">거주 호수</label><input id="room" name="room" inputmode="numeric" maxlength="4" placeholder="예: 405호" value="${esc(p.room ? p.room + '호' : '')}" required>
          <span class="muted small" id="room-help">${roomRangeText(p.building)} 입력할 수 있어요.</span></div>
        <button class="button full" type="submit">${editing ? '저장' : '시작하기'}</button>
      </form>
    </div>
  </div>`;
}

function headline() {
  if (!server.connected || !state) return { title: '서버에 연결하는 중이에요', sub: '' };
  const a = state.active;
  if (state.status === 'paused') return { title: '잠시 로봇이 멈췄어요.', sub: '관리자의 안전 확인이 필요해요.' };
  if (state.status === 'completed') return { title: '배송 및 복귀 완료', sub: '배송이 완료되었어요.' };
  if (a) {
    let title = 'ELEJarvis가 이동하고 있어요!';
    if (a.step <= 3) title = '택배를 가지러 가고 있어요!';
    else if (a.step <= 5) title = '택배를 싣고 있어요!';
    else if (a.step === 6 && state.robot.decision === 'wait') title = '엘리베이터가 혼잡해서 기다리고 있어요.';
    else if (a.step === 6) title = state.robot.elevator !== 'none' ? '엘리베이터를 타고 이동하고 있어요!' : '목적지로 이동하고 있어요!';
    else if (a.step <= 9) title = '택배를 전달하고 있어요!';
    else title = '배송을 마치고 돌아가고 있어요.';
    return { title, sub: `${a.building} · ${a.room}호` };
  }
  return { title: 'Hello! I’m ELEJarvis', sub: '필요한 순간, 문 앞까지 함께할게요.' };
}

function robotImage() {
  if (!state) return 'assets/robot-main.png';
  if (state.status === 'completed') return 'assets/robot-complete.png';
  if (state.status === 'delivering' || state.status === 'paused') return 'assets/robot-delivering.png';
  return 'assets/robot-main.png';
}

function hero() {
  const status = state ? state.status : 'waiting';
  const h = headline();
  const elevator = state && state.active ? state.robot.elevator : 'none';
  const floor = state && state.robot.floor;
  const badge = status === 'waiting' || status === 'completed' ? 'green' : 'red';
  return `<section class="hero">
    <div class="hero-head"><button class="icon-btn" data-view="menu" aria-label="메뉴">${icon('menu')}</button><span class="badge ${badge}">${STATUS_LABEL[status]}</span></div>
    <h1>${esc(h.title)}</h1><p>${esc(h.sub)}</p>
    <div class="robot-stage"><img src="${robotImage()}" alt="ELEJarvis">
      <div class="elevator" data-direction="${elevator}" aria-label="엘리베이터">
        <span class="up">▲</span><span class="floor-num">${floor ? floor + 'F' : '-'}</span><span class="down">▼</span>
      </div>
    </div>
  </section>`;
}

function progress(a) {
  const step = a.step || 0;
  return `<ol class="progress">${USER_STAGES.map((s, i) => {
    const next = USER_STAGES[i + 1];
    const done = next ? step >= next.from : step >= 12;
    const now = !done && step >= s.from;
    return `<li class="${done ? 'done' : now ? 'now' : ''}"><span class="dot">${done ? icon('check') : i + 1}</span><span>${s.name}</span></li>`;
  }).join('')}</ol>`;
}

function currentCard() {
  if (!state) return '';
  const a = state.active;
  if (a) {
    return `<article class="card current">
      <h3>현재 배송 <span>${STATUS_LABEL[state.status]}</span></h3>
      <p class="current-destination">${esc(a.building)} ${esc(a.room)}호</p>
      <p class="muted small">${esc(a.recipient)} 님 · ${esc(a.origin)} → ${esc(a.room)}호</p>
      ${progress(a)}
      <p class="step-text">${esc(a.step ? `${a.step}. ${a.stepName}` : '로봇에 요청을 보내는 중이에요')}</p>
      ${state.status === 'paused'
        ? '<button class="button full" disabled>관리자 확인 대기</button>'
        : '<button class="button danger full" data-action="stop">긴급 정지</button>'}
    </article>`;
  }
  const last = state.history[0];
  if (state.status === 'completed' && last && last.completedAt !== seenCompletedAt) {
    return `<article class="card current done-card">
      <h3>배송 완료</h3>
      <p class="current-destination">${esc(last.building)} ${esc(last.room)}호</p>
      <p class="muted small">${niceTime(last.completedAt)} 도착 · 문 앞에서 택배를 받아 주세요.</p>
      <button class="button full" data-action="ok-completed">확인</button>
    </article>`;
  }
  return `<article class="card current"><h3>현재 배송 <span>요청 대기</span></h3>
    <p>아직 진행 중인 배송이 없어요.</p><p class="muted small">건물 배치도에서 방을 고르면 ELEJarvis가 출발해요.</p>
    <button class="button full" data-view="map">배송 요청하기</button></article>`;
}

function connectionLine() {
  if (!server.connected) return '<p class="connection off"><span class="dot"></span>서버 연결 끊김</p>';
  const r = state ? state.robot : null;
  if (!r) return '';
  if (!r.amr || !r.arm) {
    const missing = [!r.amr ? 'AMR' : '', !r.arm ? '로봇팔' : ''].filter(Boolean).join(', ');
    return `<p class="connection off"><span class="dot"></span>${missing} 연결 안 됨</p>`;
  }
  const parts = ['로봇 연결됨'];
  if (r.battery != null) parts.push(`배터리 ${r.battery}%`);
  if (r.floor) parts.push(`${r.floor}층`);
  return `<p class="connection"><span class="dot"></span>${parts.join(' · ')}</p>`;
}

const TILES = [
  ['map', '건물 배치도', '목적지를 선택해요', 'map'],
  ['camera', '카메라', '로봇의 시선을 확인해요', 'camera'],
  ['bell', '배송 알림', '배송 소식을 모아봐요', 'alerts'],
  ['robot', '로봇 정보', 'ELEJarvis를 소개해요', 'robot'],
];

function home() {
  return `<div class="screen"><div class="dashboard-layout">
    <div class="dashboard-left">${hero()}
      <div class="content hero-follow"><h2 class="section-label">로봇 제어</h2><div class="tiles">
        ${TILES.map(([i, t, d, v]) => `<button class="tile" data-view="${v}"><span class="tile-title"><span class="tile-icon">${icon(i)}</span><span>${t}</span></span><p>${d}</p></button>`).join('')}
      </div></div>
    </div>
    <div class="dashboard-right content"><div class="stack"><h2 class="section-label">현재 정보</h2>${currentCard()}${connectionLine()}</div></div>
  </div></div>`;
}

function menu() {
  const items = [['map', '건물 배치도', 'map'], ['camera', '카메라', 'camera'], ['bell', '배송 알림', 'alerts'], ['robot', '로봇 정보', 'robot'], ['user', '내 정보', 'setup']];
  return `<div class="screen">${backHeader('메뉴')}<div class="content stack">
    <div class="card"><h2>${esc(profile.name)} 님</h2><p class="muted">${esc(profile.building)} · ${esc(profile.room)}호</p></div>
    <div class="menu-list">${items.map(([i, t, v]) => `<button class="menu-link" data-view="${v}">${icon(i)}${t}<span class="chevron">${icon('arrow')}</span></button>`).join('')}</div>
  </div></div>`;
}

function mapScreen() {
  const building = profile.building;
  const hyegang = building === '혜강관';
  const floor = pickedFloor;
  const rooms = roomsOn(building, floor);
  const room = rooms.includes(pickedRoom) ? pickedRoom : '';
  const src = hyegang ? (floor === 1 ? 'assets/hyegang-1.png' : 'assets/hyegang-2-7.png') : (floor === 1 ? 'assets/floor-1.png' : 'assets/floor-2-8.png');

  let destPin = '';
  if (room) {
    const idx = Number(room.slice(1)) - 1;
    const [x, y] = hyegang ? HYEGANG_PINS[idx] : (floor === 1 ? YEONAM_PINS.first : YEONAM_PINS.upper)[idx];
    destPin = `<i class="pin dest" style="left:${x}%;top:${y}%" aria-label="${room}호"></i>`;
  }
  const [ox, oy] = ORIGIN_PIN[building];
  const originPin = floor === 1 ? `<i class="pin origin" style="left:${ox}%;top:${oy}%" aria-label="출발지"></i>` : '';
  const busy = state && (state.status === 'delivering' || state.status === 'paused');

  return `<div class="screen">${backHeader('건물 배치도')}<div class="content stack">
    <p class="muted small">층과 호수를 선택하면 배치도에 목적지가 표시됩니다.</p>
    <div class="map-layout"><div class="stack">
      <div class="route-card"><div class="route-line">${icon('pin')}<span>${esc(state ? state.origin : '1층 택배 보관소')}</span></div><hr>
        <div class="route-line">${icon('pin')}<strong>${room ? `${floor}층 · ${room}호` : '호수를 선택해 주세요'}</strong></div></div>
      <div class="map-box ${hyegang ? 'tall' : ''}"><div class="map-art"><img src="${src}" alt="${building} ${floor}층 배치도">${originPin}${destPin}</div></div>
      <div class="map-legend"><span><i class="legend-dot red"></i>출발지 (1층)</span><span><i class="legend-dot blue"></i>${room ? room + '호' : '목적지'}</span></div>
      <div class="floor-tabs">${Array.from({ length: BUILDINGS[building].floors }, (_, i) => i + 1).map((n) => `<button data-floor="${n}" class="${floor === n ? 'active' : ''}">${n}층</button>`).join('')}</div>
    </div>
    <div class="route-column stack">
      <div><h2>${esc(building)}</h2><p class="muted small">${room ? `선택한 목적지 · ${floor}층 ${room}호` : rooms.length ? '배송받을 방을 선택해 주세요.' : '1층은 출발지예요. 다른 층을 선택해 주세요.'}</p></div>
      <div class="field"><label for="room-select">배송받을 방</label><select id="room-select" ${rooms.length ? '' : 'disabled'}>
        <option value="" ${room ? '' : 'selected'} disabled>호수를 선택해 주세요</option>
        ${rooms.map((r) => `<option value="${r}" ${r === room ? 'selected' : ''}>${r}호</option>`).join('')}
      </select></div>
      <button class="button full" data-action="open-sheet" ${room && !busy ? '' : 'disabled'}>${busy ? '배송 진행 중' : '선택한 방으로 배송'}</button>
    </div></div>
  </div></div>`;
}

function deliverySheet() {
  if (!sheet) return '';
  const body = sheet === 'info'
    ? `<h2>배송 정보</h2><hr><p class="muted small">받는 분 정보를 확인해 주세요.</p>
       <form id="delivery-form" class="stack">
         <div class="field"><label for="recipient">수령인</label><input id="recipient" name="recipient" value="${esc(profile.name)}" maxlength="30" required></div>
         <div class="summary-line"><span>도착지</span><strong>${esc(profile.building)} ${esc(pickedRoom)}호</strong></div>
         <button class="button full" type="submit">다음</button>
       </form>`
    : `<h2>배송을 시작할까요?</h2><hr>
       <div class="summary-line"><span>수령인</span><strong>${esc(draft.recipient)}</strong></div>
       <div class="summary-line"><span>출발지</span><strong>${esc(state ? state.origin : '')}</strong></div>
       <div class="summary-line"><span>도착지</span><strong>${esc(profile.building)} ${esc(draft.room)}호</strong></div>
       <p class="muted small">배송이 시작되면 메인 화면에서 진행 상황을 확인할 수 있어요.</p>
       <div class="sheet-actions"><button class="button secondary" data-action="sheet-back">이전</button><button class="button grow" data-action="start" ${pendingRequest || !server.connected || !state?.robot.connected || state.status === 'paused' ? 'disabled' : ''}>배송을 시작합니다</button></div>`;
  return `<div class="sheet-backdrop" data-action="close-sheet"></div>
    <section class="sheet" role="dialog" aria-modal="true"><button class="close-floating" data-action="close-sheet" aria-label="닫기">${icon('close')}</button><div class="sheet-handle"></div>${body}</section>`;
}

function camera() {
  const paused = state && state.status === 'paused';
  const url = state && state.cameraUrl;
  return `<div class="screen">${backHeader('카메라')}<div class="content stack">
    <div class="row between"><h1>로봇의 시선</h1><span class="badge ${paused ? 'red' : ''}" id="cam-badge">${paused ? '일시 정지' : '연결 대기'}</span></div>
    <div class="camera-layout">
      <div class="camera-feed">
        <div class="camera-empty" id="cam-empty">${icon('camera', 'icon-lg')}<strong>카메라 연결 대기</strong><p>로봇 카메라가 연결되면 영상이 표시됩니다.</p></div>
        <img id="cam-img" alt="로봇 카메라 영상" hidden>
      </div>
      <div class="stack">
        <article class="card"><div class="detail-grid"><div><span>카메라</span><strong>전방 카메라</strong></div><div><span>현재 층</span><strong>${state && state.robot.floor ? state.robot.floor + '층' : '-'}</strong></div></div>
          <p style="margin-top:14px" class="muted small">영상은 네트워크 상태에 따라 늦게 보일 수 있어요.</p></article>
        ${paused ? '<button class="button full" disabled>관리자 확인 대기</button>' : '<button class="button danger full" data-action="stop">긴급 정지</button>'}
      </div>
    </div>
  </div></div>`;
}

function alerts() {
  const notices = state ? state.notifications : [];
  const records = state ? state.history : [];
  return `<div class="screen">${backHeader('배송 알림')}<div class="content stack">
    <div class="row"><img src="assets/robot-main.png" alt="" style="width:72px;height:96px;object-fit:contain"><div><h1>배송 소식을 한눈에</h1><p class="muted small">알림과 완료된 배송 기록이에요.</p></div></div>
    <section class="card"><h2 class="section-label">배송 알림</h2><div class="timeline">
      ${notices.length ? notices.map((n) => `<div class="event"><time>${niceTime(n.at)}</time><h3>${esc(n.building || '')} ${esc(n.destination || '')}</h3><p>${esc(n.text)}</p></div>`).join('') : '<p class="muted">아직 알림이 없어요.</p>'}
    </div></section>
    <section class="card"><h2 class="section-label">배송 기록</h2><div class="timeline">
      ${records.length ? records.map((r) => `<div class="event ${r.failed ? 'failed' : ''}"><time>${niceTime(r.completedAt)}</time><h3>${esc(r.building)} ${esc(r.room)}호</h3><p>${esc(r.recipient)} · ${esc(r.text)}</p><p class="muted small">시작 ${niceTime(r.startedAt)}</p></div>`).join('') : '<p class="muted">완료된 배송이 없어요.</p>'}
    </div></section>
  </div></div>`;
}

function robot() {
  return `<div class="screen">${backHeader('로봇 정보')}<div class="content stack">
    <div class="robot-photo"><img src="assets/robot-actual.png" alt="ELEJarvis 실제 로봇"></div>
    <div><h1>ELEJarvis</h1><p class="muted small">엘리베이터 타는 배송 로봇</p></div>
    <article class="card about"><h3>건물 안의 마지막 이동까지</h3>
      <p>택배 보관소에서 물건을 픽업한 뒤 건물 안을 자율주행하고, 엘리베이터를 직접 타고 문 앞까지 배송합니다.</p>
      <hr><div class="detail-grid"><div><span>이동</span><strong>Swerve Drive</strong></div><div><span>인식</span><strong>Gemini Vision</strong></div><div><span>조작</span><strong>로봇팔</strong></div><div><span>서비스</span><strong>층간 배송</strong></div></div>
    </article>
  </div></div>`;
}

function desktopNav() {
  const nav = document.getElementById('desktop-nav');
  if (!nav) return;
  const items = [['map', '건물 배치도', 'map'], ['camera', '카메라', 'camera'], ['bell', '배송 알림', 'alerts'], ['robot', '로봇 정보', 'robot'], ['user', '내 정보', 'setup']];
  nav.innerHTML = `<button class="${view === 'home' ? 'active' : ''}" data-view="home">${icon('arrow')}메인</button>` +
    items.map(([i, t, v]) => `<button class="${view === v ? 'active' : ''}" data-view="${v}">${icon(i)}${t}</button>`).join('');
  document.getElementById('sidebar-user').innerHTML = profile ? `<strong>${esc(profile.name)} 님</strong><br><span class="muted">${esc(profile.building)} ${esc(profile.room)}호</span>` : '';
}

function render() {
  if (!profile && view !== 'setup') view = 'setup';
  document.body.classList.toggle('no-sidebar', !profile);
  const screens = { setup, home, menu, map: mapScreen, camera, alerts, robot };
  app.innerHTML = (screens[view] || home)() + (view === 'map' ? deliverySheet() : '');
  desktopNav();
  if (view === 'camera') drawFrame();
}

function drawFrame() {
  const img = document.getElementById('cam-img');
  if (!img) return;
  const live = () => {
    img.hidden = false;
    document.getElementById('cam-empty').hidden = true;
    const badge = document.getElementById('cam-badge');
    if (badge && !(state && state.status === 'paused')) { badge.textContent = 'LIVE'; badge.className = 'badge red'; }
  };
  if (state && state.cameraUrl && server.connected) {
    img.onload = live;
    img.onerror = () => { img.hidden = true; };
    img.src = state.cameraUrl;
    return;
  }
  if (!lastFrame || !server.connected || Date.now() - lastFrameAt >= 3000) return;
  img.src = `data:image/${lastFrame.format === 'png' ? 'png' : 'jpeg'};base64,${lastFrame.data}`;
  live();
  clearTimeout(frameTimer);
  frameTimer = setTimeout(() => { lastFrame = null; if (view === 'camera') render(); }, Math.max(0, 3000 - (Date.now() - lastFrameAt)));
}

// ----- 이벤트 -----

document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-view],[data-action],[data-floor]');
  if (!el) return;
  if (el.dataset.view) {
    navigate(el.dataset.view);
    return;
  }
  if (el.dataset.floor) {
    pickedFloor = Number(el.dataset.floor);
    pickedRoom = profile.room[0] === String(pickedFloor) ? profile.room : '';
    render();
    return;
  }
  switch (el.dataset.action) {
    case 'open-sheet':
      sheet = 'info';
      render();
      break;
    case 'close-sheet':
      sheet = null;
      render();
      break;
    case 'sheet-back':
      sheet = 'info';
      render();
      break;
    case 'start':
      if (!pendingRequest && server.send({ type: 'request_delivery', recipient: draft.recipient, building: profile.building, room: draft.room })) { pendingRequest = true; render(); }
      break;
    case 'stop':
      if (server.send({ type: 'emergency_stop' })) notify('긴급 정지 명령을 보냈어요.');
      break;
    case 'ok-completed':
      seenCompletedAt = state.history[0] && state.history[0].completedAt;
      render();
      break;
    default:
      break;
  }
});

document.addEventListener('change', (event) => {
  if (event.target.id === 'room-select') {
    pickedRoom = event.target.value;
    render();
  }
  if (event.target.id === 'building') {
    document.getElementById('room-help').textContent = `${roomRangeText(event.target.value)} 입력할 수 있어요.`;
  }
});

document.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  if (event.target.id === 'profile-form') {
    const building = form.get('building');
    const room = normalizeRoom(form.get('room'), building);
    if (!room) {
      notify(`${building}은 ${roomRangeText(building)} 입력할 수 있어요.`);
      return;
    }
    saveProfile({ name: String(form.get('name')).trim(), building, room });
    pickedFloor = Number(room[0]);
    pickedRoom = room;
    notify('저장했어요.');
    navigate('home');
  }
  if (event.target.id === 'delivery-form') {
    draft = { recipient: String(form.get('recipient')).trim(), room: pickedRoom };
    sheet = 'confirm';
    render();
  }
});

render();
