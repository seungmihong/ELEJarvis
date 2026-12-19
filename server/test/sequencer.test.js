'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DeliverySequencer, STATE } = require('../src/sequencer');

function setup(opts) {
  const seq = new DeliverySequencer({ stepTimeoutMs: 0, ...opts });
  const sent = [];
  const status = [];
  seq.on('send', (role, msg) => sent.push({ role, ...msg }));
  seq.on('status', (s) => status.push(s));
  const moves = () => sent.filter((m) => m.type === 'move_request').map((m) => m.waypoint);
  const works = () => sent.filter((m) => m.type === 'work_request').map((m) => m.task);
  return { seq, sent, status, moves, works };
}

function runOk(seq) {
  seq.request({ id: 'd1', room: '405', building: '연암관' });
  seq.onMoveFinish({ ...seq.pending, ok: true,  waypoint: 'PICKUP'  });
  seq.onWorkFinish({ ...seq.pending, ok: true,  task: 'pickup'  });
  seq.onMoveFinish({ ...seq.pending, ok: true,  waypoint: '405'  });
  seq.onWorkFinish({ ...seq.pending, ok: true,  task: 'deliver'  });
  seq.onMoveFinish({ ...seq.pending, ok: true,  waypoint: 'HOME'  });
}

test('12단계 순서대로 AMR, 로봇팔에 명령', () => {
  const t = setup();
  runOk(t.seq);
  assert.deepEqual(t.moves(), ['PICKUP', '405', 'HOME']);
  assert.deepEqual(t.works(), ['pickup', 'deliver']);
  assert.ok(t.sent.filter((m) => m.type === 'move_request').every((m) => m.role === 'amr'));
  assert.ok(t.sent.filter((m) => m.type === 'work_request').every((m) => m.role === 'arm'));
  assert.deepEqual([...new Set(t.status.map((s) => s.step))], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const last = t.status.at(-1);
  assert.equal(last.final, true);
  assert.equal(last.failed, false);
  assert.equal(t.seq.state, STATE.IDLE);
});

test('완료 메시지가 와야 다음 단계', () => {
  const t = setup();
  t.seq.request({ id: 'd1', room: '405' });
  assert.equal(t.seq.onWorkFinish({ ...t.seq.pending, ok: true,  task: 'pickup'  }), false);
  assert.equal(t.seq.onMoveFinish({ ...t.seq.pending, ok: true,  waypoint: '405'  }), false);
  assert.deepEqual(t.moves(), ['PICKUP']);
});

test('배송 중 새 요청 거부', () => {
  const t = setup();
  t.seq.request({ id: 'd1', room: '405' });
  assert.throws(() => t.seq.request({ id: 'd2', room: '301' }), { code: 'busy' });
});

test('bounded move retry, then stop', () => {
  const t = setup();
  t.seq.request({ id: 'd1', room: '405' });
  const old = {...t.seq.pending, ok: false};
  assert.equal(t.seq.onMoveFinish(old), true);
  assert.deepEqual(t.moves(), ['PICKUP', 'PICKUP']);
  assert.equal(t.seq.onMoveFinish(old), false);
  t.seq.onMoveFinish({...t.seq.pending, ok: false});
  assert.equal(t.seq.state, STATE.STOPPED);
  assert.deepEqual(t.moves(), ['PICKUP', 'PICKUP']);
  t.seq.resume();
  assert.ok(t.status.some(s => s.final && s.failed));
});

test('arm failure blocks AMR', () => {
  const t = setup();
  t.seq.request({ id: 'd1', room: '405' });
  t.seq.onMoveFinish({...t.seq.pending, ok: true});
  t.seq.onWorkFinish({...t.seq.pending, ok: false});
  assert.equal(t.seq.state, STATE.STOPPED);
  assert.deepEqual(t.moves(), ['PICKUP']);
});

test('stop invalidates pending command; reset does not replay', () => {
  const t = setup();
  t.seq.request({ id: 'd1', room: '405' });
  const previous = {...t.seq.pending, ok: true};
  t.seq.emergencyStop();
  assert.equal(t.seq.onMoveFinish(previous), false);
  t.seq.resume();
  assert.deepEqual(t.moves(), ['PICKUP']);
  t.seq.request({ id: 'd2', room: '405' });
  assert.equal(t.seq.onMoveFinish(previous), false);
});

test('cancel during arm work stops both', () => {
  const t = setup();
  t.seq.request({ id: 'd1', room: '405' });
  t.seq.onMoveFinish({...t.seq.pending, ok: true});
  t.seq.cancel();
  assert.equal(t.seq.state, STATE.STOPPED);
  assert.equal(t.sent.filter(m => m.type === 'emergency_stop').length, 2);
  assert.deepEqual(t.moves(), ['PICKUP']);
});

test('idle stop prevents request', () => {
  const t = setup();
  t.seq.emergencyStop();
  assert.throws(() => t.seq.request({id: 'd1', room: '405'}), {code: 'estop'});
  t.seq.resume();
  assert.equal(t.seq.state, STATE.IDLE);
});

test('waypoint 이름 형식', () => {
  const t = setup({ roomFormat: '{building}_{room}', pickup: 'C', home: 'A' });
  t.seq.request({ id: 'd1', room: '405', building: 'yeonam' });
  t.seq.onMoveFinish({ ...t.seq.pending, ok: true,  waypoint: 'C'  });
  t.seq.onWorkFinish({ ...t.seq.pending, ok: true,  task: 'pickup'  });
  assert.equal(t.moves().at(-1), 'yeonam_405');
});

test('응답 없으면 정지하고 자동 복귀 차단', async () => {
  const t = setup({ stepTimeoutMs: 30 });
  t.seq.request({ id: 'd1', room: '405' });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(t.seq.state, STATE.STOPPED);
  assert.deepEqual(t.moves(), ['PICKUP']);
  assert.ok(t.status.some((s) => /응답 없음/.test(s.message)));
  t.seq.dispose();
});
