'use strict';

// ELEJarvis 웹 서버 + 통합 제어
//   user : 휴대폰 웹      dev : 관리자 웹
//   amr  : 하부 Jetson amr_client (/move_request, /move_finish, 층/엘리베이터/배터리)
//   arm  : 상부 Jetson arm_client (/work_request, /work_finish)
// 배송 요청이 오면 sequencer가 12단계 순서대로 amr, arm에 명령을 보내고 완료 메시지를 기다림

const http = require('http');
const { randomUUID } = require('crypto');
const path = require('path');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const { BUILDINGS, ORIGIN, parseRoom } = require('./buildings');
const { Store } = require('./store');
const { DeliverySequencer, SequencerError, STATE } = require('./sequencer');

const ROLES = ['user', 'dev', 'amr', 'arm'];
const CAMERA_MAX_BUFFER = 512 * 1024;

const STEP_NOTICE = {
  1: '배송이 시작되었습니다.',
  5: '택배를 픽업했어요. 목적지로 이동합니다.',
  7: '문 앞에 도착했어요!',
};

// 엘리베이터 탑승 판단 (Gemini 결과): board 여유, recheck 보통, wait 혼잡, stop 위험
const DECISION_NOTICE = {
  wait: '엘리베이터가 혼잡해서 다음 엘리베이터를 기다려요.',
  stop: '안전을 위해 로봇이 잠시 멈췄어요.',
};

class ClientError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function createServer({
  port = 3000,
  host = '127.0.0.1',
  webRoot = path.join(__dirname, '..', '..', 'web'),
  dataFile = path.join(__dirname, '..', 'data', 'state.json'),
  sequencer: seqOpts = {},
  quiet = false,
  allowedBuilding = '',
} = {}) {
  const store = new Store(dataFile);
  const seq = new DeliverySequencer(seqOpts);
  const clients = new Map(); // ws -> { id, role, addr }
  const logs = [];
  let nextId = 1;

  const state = {
    status: 'waiting', // waiting, delivering, completed, paused
    active: null,
    robot: { amr: false, arm: false, connected: false, battery: null, floor: null, elevator: 'none', fsm: '', decision: '' },
  };

  function snapshot() {
    return {
      type: 'state',
      status: state.status,
      active: state.active,
      robot: state.robot,
      origin: ORIGIN,
      cameraUrl: store.data.cameraUrl,
      notifications: store.data.notifications,
      history: store.data.history,
    };
  }

  function sendTo(ws, msg) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  function socketsOf(...roles) {
    const list = [];
    for (const [ws, c] of clients) if (roles.includes(c.role) && ws.readyState === WebSocket.OPEN) list.push(ws);
    return list;
  }

  function broadcast() {
    const text = JSON.stringify(snapshot());
    socketsOf('user', 'dev').forEach((ws) => ws.send(text));
  }

  function log(level, text) {
    const entry = { type: 'log', level, text, at: new Date().toISOString() };
    logs.push(entry);
    if (logs.length > 200) logs.shift();
    if (!quiet) console.log(`[${entry.at}] ${level.toUpperCase()} ${text}`);
    socketsOf('dev').forEach((ws) => sendTo(ws, entry));
  }

  function updateConnections() {
    state.robot.amr = socketsOf('amr').length > 0;
    state.robot.arm = socketsOf('arm').length > 0;
    state.robot.connected = state.robot.amr && state.robot.arm;
  }

  // ----- 통합 제어 이벤트 -----

  seq.on('send', (role, msg) => {
    const targets = socketsOf(role);
    if (targets.length === 0) {
      log('warn', `${role.toUpperCase()} 연결 안 됨, ${msg.type} 전송 실패`);
      return;
    }
    targets.forEach((ws) => sendTo(ws, msg));
    if (msg.type === 'move_request') log('info', `AMR <- move_request ${msg.waypoint}`);
    if (msg.type === 'work_request') log('info', `ARM <- work_request ${msg.task},${msg.item}`);
  });

  seq.on('log', log);

  seq.on('status', (s) => {
    const d = state.active;
    if (!d || s.id !== d.id) {
      state.status = s.state === STATE.STOPPED ? 'paused' : 'waiting';
      broadcast();
      return;
    }

    if (s.step !== d.step) {
      d.step = s.step;
      d.stepName = s.stepName;
      d.steps.push({ step: s.step, name: s.stepName, at: new Date().toISOString() });
      if (STEP_NOTICE[s.step] && !s.failed) store.addNotification(STEP_NOTICE[s.step], 'step', d);
    }
    d.message = s.message;
    log(s.failed && s.message !== s.stepName ? 'warn' : 'info', `[${s.step}] ${s.message}`);

    if (s.state === STATE.STOPPED) state.status = 'paused';
    else if (state.status === 'paused') state.status = 'delivering';

    if (s.final) {
      const completedAt = new Date().toISOString();
      if (s.failed) {
        store.addHistory({ ...d, completedAt, failed: true, text: s.failReason || '작업 중단' });
        store.addNotification(`배송을 완료하지 못했어요. (${s.failReason || '작업 중단'})`, 'failed', d);
        state.status = 'waiting';
      } else {
        store.addHistory({ ...d, completedAt, failed: false, text: '배송이 완료되었습니다.' });
        store.addNotification('배송이 완료되었습니다.', 'completed', d);
        state.status = 'completed';
      }
      state.active = null;
    }
    broadcast();
  });

  // ----- 웹 요청 -----

  function requestDelivery(msg) {
    const building = msg.building;
    if (typeof building !== 'string' || !Object.hasOwn(BUILDINGS, building)) throw new ClientError('bad_building', '건물을 선택해 주세요');
    if (allowedBuilding && building !== allowedBuilding) throw new ClientError('bad_building', '현재 로봇이 배치된 건물이 아닙니다');
    const parsed = typeof msg.room === 'string' ? parseRoom(building, msg.room) : null;
    if (!parsed) throw new ClientError('bad_room', '배송할 수 없는 호수입니다');
    const recipient = typeof msg.recipient === 'string' ? msg.recipient.trim().slice(0, 30) : '';
    if (!recipient) throw new ClientError('bad_recipient', '수령인을 입력해 주세요');
    if (seq.busy) throw new ClientError('busy', '이미 진행 중인 배송이 있어요');
    if (!state.robot.amr) throw new ClientError('robot_offline', 'AMR이 연결되어 있지 않아요');
    if (!state.robot.arm) throw new ClientError('robot_offline', '로봇팔이 연결되어 있지 않아요');

    const id = randomUUID();
    state.active = {
      id,
      recipient,
      building,
      room: parsed.room,
      floor: parsed.floor,
      origin: ORIGIN,
      startedAt: new Date().toISOString(),
      step: 0,
      stepName: '',
      message: '',
      steps: [],
    };
    state.status = 'delivering';
    log('info', `배송 요청 ${id}: ${building} ${parsed.room}호 (${recipient})`);
    seq.request({ id, room: parsed.room, floor: parsed.floor, building, recipient });
    return id;
  }

  // ----- 로봇 메시지 -----

  function onRobotStatus(role, msg) {
    const r = state.robot;
    if (role === 'amr') {
      if (Number.isFinite(msg.battery) && msg.battery >= 0 && msg.battery <= 100) r.battery = msg.battery;
      if (Number.isInteger(msg.floor) && msg.floor >= 1 && msg.floor <= 99) r.floor = msg.floor;
      if (['up', 'down', 'none'].includes(msg.elevator)) r.elevator = msg.elevator;
      if (typeof msg.fsm === 'string') r.fsm = msg.fsm.slice(0, 100);
    }
    if (['', 'board', 'recheck', 'wait', 'stop'].includes(msg.decision) && msg.decision !== r.decision) {
      r.decision = msg.decision;
      if (DECISION_NOTICE[msg.decision] && state.active) store.addNotification(DECISION_NOTICE[msg.decision], 'elevator', state.active);
      if (msg.decision) log(msg.decision === 'stop' ? 'warn' : 'info', `엘리베이터 판단: ${msg.decision}`);
    }
    broadcast();
  }

  function relayCamera(msg) {
    if (typeof msg.data !== 'string' || msg.data.length > 2 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(msg.data) || !['jpeg', 'png', undefined].includes(msg.format)) return;
    const text = JSON.stringify({ type: 'camera_frame', format: msg.format || 'jpeg', data: msg.data });
    socketsOf('user', 'dev').forEach((ws) => { if (ws.bufferedAmount < CAMERA_MAX_BUFFER) ws.send(text); });
  }

  // ----- HTTP / WebSocket -----

  const app = express();
  app.get('/health', (req, res) => res.json({ ok: true, status: state.status, amr: state.robot.amr, arm: state.robot.arm }));
  app.get('/api/buildings', (req, res) => res.json({ buildings: BUILDINGS, origin: ORIGIN }));
  app.get('/developer', (req, res) => res.sendFile(path.join(webRoot, 'developer.html')));
  app.use(express.static(webRoot));

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 4 * 1024 * 1024 });

  wss.on('connection', (ws, req) => {
    const info = { id: nextId++, role: null, addr: req.socket.remoteAddress };
    clients.set(ws, info);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      let msg;
      try {
        msg = JSON.parse(raw.toString());
        if (!msg || typeof msg.type !== 'string') throw new ClientError('bad_message', 'type이 없습니다');
        handle(ws, info, msg);
      } catch (e) {
        let code = 'internal';
        if (e instanceof ClientError || e instanceof SequencerError) code = e.code;
        else if (e instanceof SyntaxError) code = 'bad_json';
        if (code === 'internal') log('error', `처리 오류: ${e.stack || e}`);
        sendTo(ws, { type: 'error', code, message: e.message, ref: msg ? msg.type : undefined });
        if (code === 'duplicate_robot') ws.close(1008, 'duplicate robot');
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      if (info.role === 'amr' || info.role === 'arm') {
        updateConnections();
        if (!state.robot[info.role]) {
          log('warn', `${info.role.toUpperCase()} 연결 끊김`);
          seq.onRobotDisconnected(info.role);
          if (state.active) store.addNotification('로봇과 연결이 끊겼어요. 관리자 안전 확인이 필요해요.', 'error', state.active);
        }
        broadcast();
      }
    });
    ws.on('error', () => {});
  });

  function handle(ws, info, msg) {
    if (msg.type === 'hello') {
      if (!ROLES.includes(msg.role)) throw new ClientError('bad_role', 'role은 user, dev, amr, arm');
      if (info.role) throw new ClientError('role_locked', '역할은 변경할 수 없습니다');
      if (['amr', 'arm'].includes(msg.role) && socketsOf(msg.role).length) throw new ClientError('duplicate_robot', '이미 연결된 로봇입니다');
      info.role = msg.role;
      if (info.role === 'amr' || info.role === 'arm') {
        updateConnections();
        sendTo(ws, { type: 'welcome', role: info.role });
        if (seq.state === STATE.STOPPED) sendTo(ws, { type: 'emergency_stop' });
        log('info', `${info.role.toUpperCase()} 연결됨 (${info.addr})`);
        broadcast();
      } else {
        sendTo(ws, snapshot());
        if (info.role === 'dev') sendTo(ws, { type: 'log_history', entries: logs });
      }
      return;
    }
    if (!info.role) throw new ClientError('no_role', 'hello를 먼저 보내야 합니다');
    if (msg.type === 'ping') {
      sendTo(ws, { type: 'pong' });
      return;
    }

    const key = `${info.role}:${msg.type}`;
    const ui = info.role === 'user' || info.role === 'dev';

    if (ui && msg.type === 'request_delivery') {
      const id = requestDelivery(msg);
      sendTo(ws, { type: 'ack', ref: 'request_delivery', id });
      return;
    }
    if (ui && msg.type === 'emergency_stop') {
      seq.emergencyStop();
      store.addNotification('긴급정지 명령을 보냈어요.', 'stop', state.active);
      log('warn', `긴급정지 (${info.role})`);
      broadcast();
      return;
    }
    if (info.role === 'dev' && msg.type === 'resume') {
      if (msg.confirmed !== true) throw new ClientError('confirmation_required', '현장 안전 확인이 필요합니다');
      if (!state.robot.connected) throw new ClientError('robot_offline', '로봇 연결을 확인해 주세요');
      seq.resume();
      log('info', '관리자 정지 해제 및 중단된 배송 종료');
      return;
    }

    switch (key) {
      case 'dev:cancel_delivery':
        if (!seq.busy) throw new ClientError('no_delivery', '진행 중인 배송이 없어요');
        seq.cancel();
        return;
      case 'dev:set_camera_url':
        {
          const url = typeof msg.url === 'string' ? msg.url.trim() : '';
          if (url && (url.length > 500 || !/^https?:\/\//i.test(url))) throw new ClientError('bad_url', 'HTTP(S) 영상 주소를 입력하세요');
          store.setCameraUrl(url);
        }
        broadcast();
        return;
      case 'dev:add_notification':
        if (!String(msg.text || '').trim()) throw new ClientError('empty', '알림 내용을 입력해 주세요');
        store.addNotification(String(msg.text).trim().slice(0, 200), 'custom', state.active);
        broadcast();
        return;
      case 'dev:clear_notifications':
        store.clearNotifications();
        broadcast();
        return;

      case 'amr:move_finish':
        seq.onMoveFinish(msg);
        return;
      case 'arm:work_finish':
        seq.onWorkFinish(msg);
        return;
      case 'amr:robot_status':
      case 'arm:robot_status':
        onRobotStatus(info.role, msg);
        return;
      case 'amr:camera_frame':
      case 'arm:camera_frame':
        relayCamera(msg);
        return;
      default:
        throw new ClientError('unknown_type', `처리할 수 없는 메시지: ${msg.type}`);
    }
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 10000);
  heartbeat.unref();

  return {
    app,
    state,
    store,
    sequencer: seq,
    listen() {
      return new Promise((resolve) => {
        httpServer.listen(port, host, () => {
          const addr = httpServer.address();
          log('info', `ELEJarvis 서버 http://${host}:${addr.port}`);
          resolve(addr);
        });
      });
    },
    close() {
      clearInterval(heartbeat);
      seq.dispose();
      for (const ws of wss.clients) ws.terminate();
      return new Promise((resolve) => wss.close(() => httpServer.close(() => resolve())));
    },
  };
}

module.exports = { createServer };
