// 관리자 화면: 로봇 연결 상태, 12단계 진행, 수동 제어, 로그

const app = document.getElementById('app');
let state = null;
const DECISION_LABEL = { board: '탑승 (여유)', recheck: '재확인 (보통)', wait: '대기 (혼잡)', stop: '정지 (위험)' };
let lastFrame = null;

app.innerHTML = `
  <header class="developer-head">
    <div><h1>ELEJarvis / 관리자</h1><p>웹 서버 <span id="server-conn">연결 중</span> · AMR <span id="amr-conn">-</span> · 로봇팔 <span id="arm-conn">-</span></p></div>
    <a class="button outline small-button" href="/" target="_blank" rel="noopener">사용자 화면 열기</a>
  </header>
  <div class="developer-grid">
    <section class="card stack">
      <h2>로봇 상태</h2>
      <div id="robot-panel"></div>
      <div class="control-grid">
        <button class="button danger" data-cmd="emergency_stop">긴급정지</button>
        <button class="button secondary" data-cmd="resume">안전 확인 후 초기화</button>
        <button class="button secondary full-row" data-cmd="cancel_delivery">배송 취소 (정지)</button>
      </div>
      <h2>카메라</h2>
      <div class="camera-feed small-feed"><div class="camera-empty" id="cam-empty">${icon('camera', 'icon-lg')}<strong>영상 없음</strong></div><img id="cam-img" alt="" hidden></div>
    </section>

    <section class="card stack">
      <h2>현재 배송</h2>
      <div id="delivery-panel"></div>
      <h2>테스트 배송 요청</h2>
      <form id="test-form" class="stack-sm">
        <div class="row">
          <select name="building" class="grow"><option>연암관</option><option>혜강관</option></select>
          <input name="room" placeholder="호수 (예: 405)" class="grow" required>
        </div>
        <input name="recipient" placeholder="수령인" value="테스트" required>
        <button class="button full" type="submit">배송 요청 보내기</button>
      </form>
    </section>

    <section class="card stack">
      <h2>알림</h2>
      <form id="notice-form" class="stack-sm"><input name="text" placeholder="사용자에게 보낼 알림" required><button class="button full" type="submit">알림 추가</button></form>
      <button class="button outline full" data-cmd="clear_notifications">알림 전체 삭제</button>
      <h2>카메라 주소</h2>
      <form id="camera-form" class="stack-sm"><input name="url" placeholder="MJPEG 주소 (비우면 ROS2 영상 사용)"><button class="button outline full" type="submit">적용</button></form>
      <h2>배송 기록</h2>
      <div id="history-panel" class="history-list"></div>
    </section>

    <section class="card log-card">
      <div class="row between"><h2>로그</h2><button class="button secondary small-button" id="clear-log">지우기</button></div>
      <div id="log" class="log"></div>
    </section>
  </div>`;

const server = connectServer('dev', onMessage, (ok) => {
  document.getElementById('server-conn').textContent = ok ? '연결됨' : '끊김';
  document.getElementById('server-conn').className = ok ? 'ok' : 'bad';
  if (!ok) {
    for (const role of ['amr', 'arm']) document.getElementById(role + '-conn').textContent = '-';
    document.getElementById('cam-img').hidden = true;
    document.getElementById('cam-empty').hidden = false;
  }
});

function onMessage(msg) {
  if (msg.type === 'state') {
    state = msg;
    renderPanels();
  } else if (msg.type === 'log') {
    addLog(msg);
  } else if (msg.type === 'log_history') {
    msg.entries.forEach(addLog);
  } else if (msg.type === 'camera_frame') {
    if (state?.cameraUrl) return;
    lastFrame = msg;
    drawFrame();
    clearTimeout(drawFrame.timer);
    drawFrame.timer = setTimeout(() => { lastFrame = null; document.getElementById('cam-img').hidden = true; document.getElementById('cam-empty').hidden = false; }, 3000);
  } else if (msg.type === 'error') {
    notify(msg.message);
  } else if (msg.type === 'ack') {
    notify(`배송 요청 접수 (${msg.id})`);
  }
}

function addLog(entry) {
  const box = document.getElementById('log');
  const line = document.createElement('div');
  line.className = entry.level;
  line.innerHTML = `<span class="t">${clockTime(entry.at)}</span>${esc(entry.text)}`;
  box.appendChild(line);
  while (box.childElementCount > 300) box.firstChild.remove();
  box.scrollTop = box.scrollHeight;
}

function renderPanels() {
  const r = state.robot;
  for (const role of ['amr', 'arm']) {
    const el = document.getElementById(`${role}-conn`);
    el.textContent = r[role] ? '연결됨' : '끊김';
    el.className = r[role] ? 'ok' : 'bad';
  }

  const elevator = { up: '▲ 상승', down: '▼ 하강', none: '미탑승' }[r.elevator] || '미탑승';
  document.getElementById('robot-panel').innerHTML = `<div class="detail-grid four">
    <div><span>상태</span><strong>${STATUS_LABEL[state.status]}</strong></div>
    <div><span>배터리</span><strong>${r.battery != null ? r.battery + '%' : '-'}</strong></div>
    <div><span>현재 층</span><strong>${r.floor ? r.floor + '층' : '-'}</strong></div>
    <div><span>엘리베이터</span><strong>${elevator}</strong></div>
    <div><span>로봇 FSM</span><strong>${esc(r.fsm || '-')}</strong></div>
    <div><span>탑승 판단</span><strong>${esc(DECISION_LABEL[r.decision] || '-')}</strong></div>
  </div>`;

  const a = state.active;
  const panel = document.getElementById('delivery-panel');
  if (!a) {
    panel.innerHTML = '<p class="muted">진행 중인 배송이 없어요.</p>';
  } else {
    const times = {};
    a.steps.forEach((s) => { times[s.step] = s.at; });
    panel.innerHTML = `<p><strong>${esc(a.id)}</strong> · ${esc(a.building)} ${esc(a.room)}호 · ${esc(a.recipient)}</p>
      <p class="muted small">${esc(a.message)}</p>
      <ol class="step-list">${Object.keys(STEP_NAMES).map((k) => {
        const n = Number(k);
        const cls = n < a.step ? 'done' : n === a.step ? 'now' : '';
        return `<li class="${cls}"><span>${n}. ${STEP_NAMES[n]}</span><time>${clockTime(times[n])}</time></li>`;
      }).join('')}</ol>`;
  }

  document.getElementById('history-panel').innerHTML = state.history.length
    ? state.history.slice(0, 15).map((h) => `<div class="history-item ${h.failed ? 'failed' : ''}"><strong>${esc(h.building)} ${esc(h.room)}호</strong><span>${esc(h.recipient)} · ${esc(h.text)}</span><time>${niceTime(h.startedAt)} ~ ${niceTime(h.completedAt)}</time></div>`).join('')
    : '<p class="muted small">기록 없음</p>';

  const camInput = document.querySelector('#camera-form input');
  if (document.activeElement !== camInput) camInput.value = state.cameraUrl || '';
  const img = document.getElementById('cam-img');
  const url = state.cameraUrl || '';
  if (img.dataset.url !== url) {
    img.dataset.url = url;
    clearTimeout(drawFrame.timer);
    img.hidden = true;
    document.getElementById('cam-empty').hidden = false;
    if (url) {
      img.onload = () => { img.hidden = false; document.getElementById('cam-empty').hidden = true; };
      img.onerror = () => { img.hidden = true; document.getElementById('cam-empty').hidden = false; };
      img.src = url;
    } else { img.removeAttribute('src'); }
  }
}

function drawFrame() {
  if (!lastFrame) return;
  const img = document.getElementById('cam-img');
  img.src = `data:image/${lastFrame.format === 'png' ? 'png' : 'jpeg'};base64,${lastFrame.data}`;
  img.hidden = false;
  document.getElementById('cam-empty').hidden = true;
}

document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-cmd]');
  if (el) {
    const cmd = el.dataset.cmd;
    if ((cmd === 'cancel_delivery' || cmd === 'clear_notifications') && !confirm('진행할까요?')) return;
    if (cmd === 'resume' && !confirm('현장에서 AMR과 로봇팔이 안전하게 멈췄고 작업 공간이 안전한지 확인했나요? 중단된 배송은 종료됩니다.')) return;
    server.send({ type: cmd, ...(cmd === 'resume' ? { confirmed: true } : {}) });
  }
  if (event.target.id === 'clear-log') document.getElementById('log').innerHTML = '';
});

document.addEventListener('submit', (event) => {
  event.preventDefault();
  const f = new FormData(event.target);
  if (event.target.id === 'test-form') {
    server.send({ type: 'request_delivery', building: f.get('building'), room: f.get('room'), recipient: f.get('recipient') });
  } else if (event.target.id === 'notice-form') {
    if (server.send({ type: 'add_notification', text: f.get('text') })) event.target.reset();
  } else if (event.target.id === 'camera-form') {
    server.send({ type: 'set_camera_url', url: f.get('url') });
    notify('카메라 주소를 적용했어요.');
  }
});
