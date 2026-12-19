// 사용자 화면, 관리자 화면 공통: 서버 연결, 아이콘, 알림 등

const STEP_NAMES = {
  1: '배송 요청', 2: '픽업 장소 이동', 3: '픽업 장소 도착', 4: '물건 픽업 요청',
  5: '픽업 완료', 6: '목적지 이동', 7: '목적지 도착', 8: '물건 전달 요청',
  9: '전달 완료', 10: 'AMR 복귀', 11: '복귀 완료', 12: '전체 배송 완료',
};

const STATUS_LABEL = { waiting: '대기 중', delivering: '배송 중', completed: '배송 완료', paused: '일시 정지' };

const ICONS = {
  menu: 'M4 6h16M4 12h16M4 18h16',
  back: 'M15 5l-7 7 7 7',
  close: 'M6 6l12 12M18 6L6 18',
  map: 'M3 10l9-7 9 7M5 9v12h14V9M9 21v-8h6v8',
  camera: 'M3 7h5l2-3h4l2 3h5v14H3z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  bell: 'M6 9a6 6 0 0 1 12 0v7l3 2H3l3-2z M10 21h4',
  robot: 'M5 7h14v13H5z M12 3v4M8 12h1M15 12h1',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 22v-3a8 8 0 0 1 16 0v3',
  pin: 'M19 10c0 6-7 11-7 11S5 16 5 10a7 7 0 0 1 14 0z M14 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  check: 'M5 12l4 4L19 6',
  stop: 'M6 6h12v12H6z',
};

function icon(name, extra) {
  return `<svg class="icon ${extra || ''}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name] || ICONS.robot}"/></svg>`;
}

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function niceTime(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

function clockTime(iso) {
  return iso ? new Date(iso).toTimeString().slice(0, 8) : '';
}

function notify(message, ms) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { toast.hidden = true; }, ms || 3000);
}

// 서버 WebSocket 연결. 끊기면 3초 후 다시 연결
function connectServer(role, onMessage, onConnection) {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host || 'localhost:3000'}/ws`;
  const conn = { ws: null, connected: false };

  function open() {
    const ws = new WebSocket(url);
    conn.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'hello', role }));

    };
    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (e) {
        return;
      }
      if (!conn.connected && msg.type === 'state') {
        conn.connected = true;
        if (onConnection) onConnection(true);
      }
      onMessage(msg);
    };
    ws.onclose = () => {
      conn.connected = false;
      if (onConnection) onConnection(false);
      setTimeout(open, 3000);
    };
  }

  conn.send = (msg) => {
    if (!conn.connected || conn.ws.readyState !== WebSocket.OPEN) {
      notify('서버에 연결되어 있지 않아요');
      return false;
    }
    try { conn.ws.send(JSON.stringify(msg)); return true; }
    catch { notify('서버 연결이 끊겼어요'); return false; }
  };

  if (location.protocol === 'file:') {
    notify('npm start 실행 후 http 주소로 열어 주세요', 6000);
  } else {
    open();
  }
  return conn;
}
