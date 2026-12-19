'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');
const { createServer } = require('../src/server');
const { parseRoom } = require('../src/buildings');

function open(url, role) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const inbox = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      const i = waiters.findIndex((w) => w.pred(msg));
      if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
      else inbox.push(msg);
    });
    ws.next = (pred) => {
      const i = inbox.findIndex(pred);
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((res, rej) => {
        waiters.push({ pred, resolve: res });
        setTimeout(() => rej(new Error('timeout')), 2000).unref();
      });
    };
    ws.json = (m) => ws.send(JSON.stringify(m));
    ws.on('open', () => {
      if (role) ws.json({ type: 'hello', role });
      resolve(ws);
    });
    ws.on('error', reject);
  });
}

async function start(t, opts = {}) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ele-')), 'state.json');
  const server = createServer({ port: 0, quiet: true, dataFile, sequencer: { stepTimeoutMs: 0 }, ...opts });
  const { port } = await server.listen();
  t.after(() => server.close());
  return { server, url: `ws://127.0.0.1:${port}/ws`, http: `http://127.0.0.1:${port}`, dataFile };
}

test('호수 범위 확인', () => {
  assert.deepEqual(parseRoom('연암관', '405호'), { floor: 4, room: '405' });
  assert.equal(parseRoom('연암관', '411'), null);
  assert.equal(parseRoom('혜강관', '105'), null);
  assert.deepEqual(parseRoom('혜강관', '711'), { floor: 7, room: '711' });
  assert.equal(parseRoom('없는관', '405'), null);
});

async function robots(url) {
  const amr = await open(url, 'amr');
  const arm = await open(url, 'arm');
  return { amr, arm };
}

test('배송 요청 -> 서버가 AMR, 로봇팔 순서대로 지휘 -> 완료 기록', async (t) => {
  const { url, dataFile } = await start(t);
  const { amr, arm } = await robots(url);
  const user = await open(url, 'user');
  await user.next((m) => m.type === 'state' && m.robot.connected);

  user.json({ type: 'request_delivery', building: '연암관', room: '405호', recipient: '테스트' });
  await user.next((m) => m.type === 'ack');

  const complete = async (socket, type, field, expected) => {
    const request = await socket.next(m => m.type === type + '_request');
    assert.equal(request[field], expected);
    socket.json({ ...request, type: type + '_finish', ok: true });
  };
  await complete(amr, 'move', 'waypoint', 'PICKUP');
  await complete(arm, 'work', 'task', 'pickup');
  amr.json({ type: 'robot_status', battery: 80, floor: 4, elevator: 'up', fsm: 'ELEVATOR_RIDE', decision: 'board' });
  await complete(amr, 'move', 'waypoint', '405');
  await complete(arm, 'work', 'task', 'deliver');
  await complete(amr, 'move', 'waypoint', 'HOME');

  const done = await user.next((m) => m.type === 'state' && m.status === 'completed');
  assert.equal(done.active, null);
  assert.equal(done.history[0].room, '405');
  assert.equal(done.history[0].failed, false);
  assert.equal(done.history[0].steps.length, 12);
  assert.equal(done.robot.floor, 4);
  assert.ok(done.notifications.some((n) => n.text === '배송이 완료되었습니다.'));
  assert.ok(done.notifications.some((n) => n.text === '문 앞에 도착했어요!'));
  assert.equal(JSON.parse(fs.readFileSync(dataFile, 'utf8')).history.length, 1);
  for (const w of [amr, arm, user]) w.close();
});

test('AMR, 로봇팔 둘 다 연결돼야 요청 가능, 잘못된 호수/중복 거부', async (t) => {
  const { url } = await start(t);
  const user = await open(url, 'user');
  user.json({ type: 'request_delivery', building: '연암관', room: '405', recipient: 'a' });
  assert.equal((await user.next((m) => m.type === 'error')).code, 'robot_offline');

  const amr = await open(url, 'amr');
  await user.next((m) => m.type === 'state' && m.robot.amr);
  user.json({ type: 'request_delivery', building: '연암관', room: '405', recipient: 'a' });
  assert.match((await user.next((m) => m.type === 'error')).message, /로봇팔/);

  const arm = await open(url, 'arm');
  await user.next((m) => m.type === 'state' && m.robot.connected);
  user.json({ type: 'request_delivery', building: '연암관', room: '999', recipient: 'a' });
  assert.equal((await user.next((m) => m.type === 'error')).code, 'bad_room');
  user.json({ type: 'request_delivery', building: '연암관', room: '405', recipient: 'a' });
  await user.next((m) => m.type === 'ack');
  user.json({ type: 'request_delivery', building: '연암관', room: '301', recipient: 'b' });
  assert.equal((await user.next((m) => m.type === 'error')).code, 'busy');
  for (const w of [amr, arm, user]) w.close();
});

test('arm failure: stop, confirmed admin reset, failed history', async (t) => {
  const { url } = await start(t);
  const { amr, arm } = await robots(url);
  const user = await open(url, 'user');
  const dev = await open(url, 'dev');
  await user.next(m => m.type === 'state' && m.robot.connected);
  user.json({type:'request_delivery', building:'혜강관', room:'205', recipient:'test'});
  const move = await amr.next(m => m.type === 'move_request');
  amr.json({...move, type:'move_finish', ok:true});
  const work = await arm.next(m => m.type === 'work_request');
  arm.json({...work, type:'work_finish', ok:false});
  await amr.next(m => m.type === 'emergency_stop');
  await arm.next(m => m.type === 'emergency_stop');
  await user.next(m => m.type === 'state' && m.status === 'paused');
  user.json({type:'resume', confirmed:true});
  assert.equal((await user.next(m => m.type === 'error')).code, 'unknown_type');
  dev.json({type:'resume'});
  assert.equal((await dev.next(m => m.type === 'error')).code, 'confirmation_required');
  dev.json({type:'resume', confirmed:true});
  const done = await user.next(m => m.type === 'state' && m.history.length === 1);
  assert.equal(done.history[0].failed, true);
  assert.match(done.history[0].text, /픽업 실패/);
});

test('duplicate robot/role change rejected; disconnect latches stop', async (t) => {
  const { url } = await start(t);
  const { amr, arm } = await robots(url);
  const user = await open(url, 'user');
  await user.next(m => m.type === 'state' && m.robot.connected);
  const duplicate = await open(url, 'amr');
  assert.equal((await duplicate.next(m => m.type === 'error')).code, 'duplicate_robot');
  user.json({type:'hello', role:'dev'});
  assert.equal((await user.next(m => m.type === 'error')).code, 'role_locked');
  user.json({type:'request_delivery', building:'연암관', room:'405', recipient:'test'});
  await amr.next(m => m.type === 'move_request');
  amr.close();
  await arm.next(m => m.type === 'emergency_stop');
  await user.next(m => m.type === 'state' && m.status === 'paused');
  const replacement = await open(url, 'amr');
  await replacement.next(m => m.type === 'emergency_stop');
});

test('엘리베이터 혼잡 판단 알림, 카메라 중계', async (t) => {
  const { url } = await start(t);
  const { amr, arm } = await robots(url);
  const user = await open(url, 'user');
  await user.next((m) => m.type === 'state' && m.robot.connected);
  user.json({ type: 'request_delivery', building: '연암관', room: '405', recipient: 'a' });
  await user.next((m) => m.type === 'ack');
  amr.json({ type: 'robot_status', decision: 'wait' });
  const s = await user.next((m) => m.type === 'state' && m.robot.decision === 'wait');
  assert.match(s.notifications[0].text, /혼잡/);
  arm.json({ type: 'camera_frame', data: 'AAAA' });
  assert.equal((await user.next((m) => m.type === 'camera_frame')).data, 'AAAA');
  for (const w of [amr, arm, user]) w.close();
});

test('페이지 제공', async (t) => {
  const { http } = await start(t);
  assert.match(await (await fetch(http + '/')).text(), /ELEJarvis/);
  assert.match(await (await fetch(http + '/developer')).text(), /관리자/);
  assert.equal((await (await fetch(http + '/health')).json()).ok, true);
});
