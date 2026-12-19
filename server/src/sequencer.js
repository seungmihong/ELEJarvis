'use strict';

const { randomUUID } = require('crypto');
const { EventEmitter } = require('events');

// 배송 순서 (통합 제어)
//  1 배송 요청        2 픽업 장소 이동   3 픽업 장소 도착
//  4 물건 픽업 요청   5 픽업 완료        6 목적지 이동
//  7 목적지 도착      8 물건 전달 요청   9 전달 완료
// 10 AMR 복귀        11 복귀 완료       12 전체 배송 완료
//
// 각 단계는 완료 메시지(move_finish, work_finish)가 와야 다음으로 넘어감
// 이벤트: send(role, msg)  role은 'amr' 또는 'arm'
//         status(info)     단계가 바뀌거나 메시지가 생길 때
//         log(level, text)

const STEP_NAMES = {
  1: '배송 요청',
  2: '픽업 장소 이동',
  3: '픽업 장소 도착',
  4: '물건 픽업 요청',
  5: '픽업 완료',
  6: '목적지 이동',
  7: '목적지 도착',
  8: '물건 전달 요청',
  9: '전달 완료',
  10: 'AMR 복귀',
  11: '복귀 완료',
  12: '전체 배송 완료',
};

const STATE = {
  IDLE: 'IDLE',
  TO_PICKUP: 'TO_PICKUP',
  PICKING: 'PICKING',
  TO_DEST: 'TO_DEST',
  DELIVERING: 'DELIVERING',
  RETURNING: 'RETURNING',
  STOPPED: 'STOPPED',
};

const MOVING = [STATE.TO_PICKUP, STATE.TO_DEST, STATE.RETURNING];

class SequencerError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class DeliverySequencer extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.pickup = opts.pickup || 'PICKUP';
    this.home = opts.home || 'HOME';
    this.roomFormat = opts.roomFormat || '{room}'; // 예: '{building}_{room}'
    this.moveRetries = opts.moveRetries ?? 1;
    this.stepTimeoutMs = opts.stepTimeoutMs ?? 300000; // 엘리베이터 대기 시간 고려

    this.state = STATE.IDLE;
    this.delivery = null;
    this.step = 0;
    this.target = null;
    this.retriesLeft = 0;
    this.failed = false;
    this.failReason = '';
    this.timer = null;
    this.pending = null;
  }

  // ----- 웹 명령 -----

  request(delivery) {
    if (this.state === STATE.STOPPED) throw new SequencerError('estop', '긴급정지 상태입니다');
    if (this.state !== STATE.IDLE) throw new SequencerError('busy', '이전 배송이 끝나지 않았습니다');
    if (!delivery || !delivery.room) throw new SequencerError('bad_request', 'room이 없습니다');
    this.delivery = { item: 'box', ...delivery };
    this.failed = false;
    this.failReason = '';
    this.setStep(1);
    this.move(STATE.TO_PICKUP, this.pickup, 2);
  }

  emergencyStop(reason = '긴급정지') {
    if (this.state === STATE.STOPPED) return;
    this.state = STATE.STOPPED;
    this.clearTimer();
    this.pending = null;
    this.failed = Boolean(this.delivery);
    this.failReason = reason;
    this.emit('send', 'amr', { type: 'emergency_stop' });
    this.emit('send', 'arm', { type: 'emergency_stop' });
    this.status(reason);
  }

  resume() {
    if (this.state !== STATE.STOPPED) throw new SequencerError('not_stopped', '긴급정지 상태가 아닙니다');
    this.state = STATE.IDLE;
    if (this.delivery) this.status(this.failReason, true);
    this.delivery = null;
    this.target = null;
    this.step = 0;
    this.failed = false;
    this.failReason = '';
    this.emit('send', 'amr', { type: 'resume' });
    this.emit('send', 'arm', { type: 'resume' });
    this.status('정지 해제');
  }

  cancel() {
    if (!this.delivery) throw new SequencerError('no_delivery', '진행 중인 배송이 없습니다');
    this.emergencyStop('배송 취소');
  }

  matches(msg, name) {
    const p = this.pending;
    return p && typeof msg.ok === 'boolean' && msg.deliveryId === p.deliveryId &&
      msg.commandId === p.commandId && msg[name] === p[name];
  }

  // ----- 로봇 응답 -----

  onMoveFinish(msg) {
    const { waypoint, ok } = msg;
    if (!this.matches(msg, "waypoint")) return false;
    if (!MOVING.includes(this.state)) {
      this.emit('log', 'warn', `move_finish 무시 (현재 ${this.state})`);
      return false;
    }
    if (waypoint !== this.target) {
      this.emit('log', 'warn', `move_finish 목적지가 다름: ${waypoint} / ${this.target}`);
      return false;
    }
    this.clearTimer();
    this.pending = null;

    if (!ok) {
      if (this.retriesLeft > 0) {
        this.retriesLeft -= 1;
        this.status(`${waypoint} 도착 실패, 다시 이동`);
        this.sendMove();
        return true;
      }
      this.fail(`${waypoint} 도착 실패`);
      return true;
    }

    if (this.state === STATE.TO_PICKUP) {
      this.setStep(3);
      this.state = STATE.PICKING;
      this.setStep(4);
      this.sendWork('pickup');
    } else if (this.state === STATE.TO_DEST) {
      this.setStep(7);
      this.state = STATE.DELIVERING;
      this.setStep(8);
      this.sendWork('deliver');
    } else {
      // 복귀 완료
      this.state = STATE.IDLE;
      this.target = null;
      if (this.failed) {
        this.setStep(11, true);
      } else {
        this.setStep(11);
        this.setStep(12, true);
      }
      this.delivery = null;
    }
    return true;
  }

  onWorkFinish(msg) {
    const { task, ok } = msg;
    if (!this.matches(msg, "task")) return false;
    if (this.state === STATE.PICKING && task === 'pickup') {
      this.clearTimer();
      this.pending = null;
      if (!ok) {
        this.fail('물건 픽업 실패');
        return true;
      }
      this.setStep(5);
      this.move(STATE.TO_DEST, this.roomWaypoint(), 6);
      return true;
    }
    if (this.state === STATE.DELIVERING && task === 'deliver') {
      this.clearTimer();
      this.pending = null;
      if (!ok) {
        this.fail('물건 전달 실패');
        return true;
      }
      this.setStep(9);
      this.goHome();
      return true;
    }
    this.emit('log', 'warn', `work_finish 무시: ${task} (현재 ${this.state})`);
    return false;
  }

  onRobotDisconnected(role) {
    this.emergencyStop(`${role.toUpperCase()} 연결 끊김`);
  }

  get busy() {
    return this.state !== STATE.IDLE;
  }

  dispose() {
    this.clearTimer();
  }

  // ----- 내부 -----

  roomWaypoint() {
    return this.roomFormat.replace(/\{(\w+)\}/g, (_, k) => (this.delivery[k] != null ? this.delivery[k] : ''));
  }

  move(state, waypoint, step) {
    this.state = state;
    this.target = waypoint;
    this.retriesLeft = this.moveRetries;
    this.setStep(step);
    this.sendMove();
  }

  sendMove() {
    this.pending = { type: 'move_request', waypoint: this.target, deliveryId: this.delivery.id, commandId: randomUUID() };
    this.emit('send', 'amr', this.pending);
    this.startTimer();
  }

  sendWork(task) {
    this.pending = { type: 'work_request', task, item: this.delivery.item, deliveryId: this.delivery.id, commandId: randomUUID() };
    this.emit('send', 'arm', this.pending);
    this.startTimer();
  }

  goHome(message) {
    this.move(STATE.RETURNING, this.home, 10);
    if (message) this.status(message);
  }

  fail(reason) {
    this.emergencyStop(reason);
  }

  startTimer() {
    this.clearTimer();
    if (!this.stepTimeoutMs) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.fail(`${STEP_NAMES[this.step] || ''} 단계 응답 없음`);
    }, this.stepTimeoutMs);
    if (this.timer.unref) this.timer.unref();
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  setStep(step, final = false) {
    this.step = step;
    this.status(STEP_NAMES[step], final);
  }

  status(message, final = false) {
    this.emit('status', {
      id: this.delivery ? this.delivery.id : null,
      step: this.step,
      stepName: STEP_NAMES[this.step] || '',
      state: this.state,
      message,
      failed: this.failed,
      failReason: this.failReason,
      final,
    });
  }
}

module.exports = { DeliverySequencer, SequencerError, STEP_NAMES, STATE };
