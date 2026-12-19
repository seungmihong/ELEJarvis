// 로봇 없이 테스트할 때 쓰는 가상 AMR, 로봇팔 (amr_client, arm_client 대신 접속)
// node scripts/test_robot.js ws://localhost:3000/ws
// SPEED=3 이면 3배 빠르게
'use strict';

const path = require('path');
const WebSocket = require(require.resolve('ws', { paths: [path.join(__dirname, '..', 'server')] }));

const URL = process.argv[2] || 'ws://localhost:3000/ws';
const SPEED = Number(process.env.SPEED || 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms / SPEED));

function connect(role, onMessage) {
  const st = { ws: null, stopped: false };
  const open = () => {
    const ws = new WebSocket(URL);
    st.ws = ws;
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', role }));
      console.log(`[${role}] 연결됨`);
    });
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'emergency_stop') st.stopped = true;
      if (msg.type === 'resume') st.stopped = false;
      onMessage(msg, st);
    });
    ws.on('close', () => { st.stopped = true; setTimeout(open, 3000); });
    ws.on('error', () => {});
  };
  st.send = (m) => {
    if (st.ws && st.ws.readyState === WebSocket.OPEN) st.ws.send(JSON.stringify(m));
  };
  open();
  return st;
}

// 정지 또는 새 명령 수신 시 기존 모의 작업 종료
async function work(st, ms, isCurrent) {
  let left = ms;
  while (left > 0) {
    await sleep(100);
    if (!isCurrent() || st.stopped) return false;
    if (!st.stopped) left -= 100;
  }
  return true;
}

// ----- AMR -----
const robot = { battery: 87, floor: 1, elevator: 'none', fsm: 'IDLE', decision: '' };
let moveSeq = 0;
let rides = 0;

function floorOf(waypoint) {
  return /^\d{3}$/.test(waypoint) ? Number(waypoint[0]) : 1; // PICKUP, HOME은 1층
}

const amr = connect('amr', async (msg, st) => {
  if (msg.type === 'emergency_stop') { moveSeq++; return; }
  if (msg.type !== 'move_request') return;
  const my = ++moveSeq;
  const cur = () => my === moveSeq;
  const target = floorOf(msg.waypoint);
  console.log(`[amr] 이동 -> ${msg.waypoint}`);
  robot.fsm = 'NAVIGATING';

  if (target !== robot.floor) {
    if (!(await work(st, 1500, cur))) return;
    robot.fsm = 'ELEVATOR_WAIT';
    // 두 번에 한 번은 엘리베이터가 혼잡하다고 판단해서 한 번 보내고 다음 것을 탐
    if (rides++ % 2 === 0) {
      robot.decision = 'wait';
      if (!(await work(st, 2500, cur))) return;
    }
    robot.decision = 'board';
    robot.fsm = 'BUTTON_PRESS';
    if (!(await work(st, 1500, cur))) return;
    robot.fsm = 'ELEVATOR_RIDE';
    robot.elevator = target > robot.floor ? 'up' : 'down';
    while (robot.floor !== target) {
      if (!(await work(st, 1200, cur))) return;
      robot.floor += target > robot.floor ? 1 : -1;
    }
    robot.elevator = 'none';
    robot.decision = '';
    robot.fsm = 'NAVIGATING';
  }
  if (!(await work(st, 2000, cur))) return;
  robot.fsm = msg.waypoint === 'HOME' ? 'IDLE' : 'DOCKED';
  if (msg.waypoint === 'HOME') robot.battery = Math.max(20, robot.battery - 3);
  st.send({ type: 'move_finish', waypoint: msg.waypoint, ok: true, deliveryId: msg.deliveryId, commandId: msg.commandId });
  console.log(`[amr] 도착 ${msg.waypoint}`);
});
setInterval(() => amr.send({ type: 'robot_status', ...robot }), 500);

// ----- 로봇팔 -----
let workSeq = 0;
connect('arm', async (msg, st) => {
  if (msg.type === 'work_cancel' || msg.type === 'emergency_stop') {
    workSeq++;
    console.log('[arm] 작업 취소');
    return;
  }
  if (msg.type !== 'work_request') return;
  const my = ++workSeq;
  console.log(`[arm] ${msg.task} ${msg.item}`);
  robot.fsm = msg.task === 'pickup' ? 'PICKING' : 'DELIVERING';
  if (!(await work(st, 2500, () => my === workSeq))) return;
  st.send({ type: 'work_finish', task: msg.task, ok: true, deliveryId: msg.deliveryId, commandId: msg.commandId });
  console.log(`[arm] ${msg.task} 완료`);
});
