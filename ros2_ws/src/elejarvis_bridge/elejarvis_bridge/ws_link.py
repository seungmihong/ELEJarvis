# 서버 WebSocket 연결 (끊기면 다시 접속)
# rclpy spin과 따로 돌도록 스레드에서 실행

import json
import threading
import time

import websocket  # pip install websocket-client


class WsLink:
    def __init__(self, url, role, name, on_message, logger=None, reconnect_sec=3.0, on_disconnect=None):
        self.url = url
        self.role = role
        self.name = name
        self.on_message = on_message
        self.reconnect_sec = reconnect_sec
        self.logger = logger
        self.on_disconnect = on_disconnect
        self.app = None
        self.connected_event = threading.Event()
        self.stop_event = threading.Event()
        self.send_lock = threading.Lock()
        self.thread = threading.Thread(target=self.run, daemon=True)

    def start(self):
        self.thread.start()

    def stop(self):
        self.stop_event.set()
        if self.app:
            self.app.close()
        if self.thread.is_alive() and threading.current_thread() is not self.thread:
            self.thread.join(timeout=6)

    @property
    def connected(self):
        return self.connected_event.is_set()

    def send(self, msg):
        if not self.connected or self.app is None:
            return False
        try:
            with self.send_lock:
                self.app.send(json.dumps(msg, ensure_ascii=False))
            return True
        except Exception as e:
            self.warn(f'send 실패: {e}')
            return False

    def run(self):
        while not self.stop_event.is_set():
            self.app = websocket.WebSocketApp(
                self.url,
                on_open=self.on_open,
                on_message=self.on_raw_message,
                on_close=self.on_close,
            )
            self.app.run_forever(ping_interval=10, ping_timeout=5)
            self.disconnected()
            self.stop_event.wait(self.reconnect_sec)

    def on_open(self, app):
        app.send(json.dumps({'type': 'hello', 'role': self.role, 'name': self.name}))
        if self.logger:
            self.logger.info(f'서버 연결됨 {self.url} ({self.role})')

    def on_raw_message(self, _app, raw):
        try:
            msg = json.loads(raw)
        except ValueError:
            self.warn('JSON 아님')
            return
        if not isinstance(msg, dict):
            return
        if msg.get('type') == 'welcome' and msg.get('role') == self.role:
            self.connected_event.set()
        if msg.get('type') == 'error':
            self.warn(f"서버 오류 [{msg.get('code')}] {msg.get('message')}")
        try:
            self.on_message(msg)
        except Exception as e:
            self.warn(f'메시지 처리 오류: {e}')

    def on_close(self, _app, code, reason):
        if self.connected:
            self.warn(f'연결 끊김 ({code}), {self.reconnect_sec}초 후 재접속')
        self.disconnected()

    def disconnected(self):
        was_connected = self.connected
        self.connected_event.clear()
        if was_connected and self.on_disconnect:
            self.on_disconnect()

    def warn(self, text):
        if self.logger:
            self.logger.warn(text)


# 완료 토픽 문자열: "이름" 또는 실패 시 "이름,FAIL"
def parse_finish(text):
    parts = [p.strip() for p in text.split(',')]
    if not parts[0] or len(parts) > 2 or (len(parts) == 2 and parts[1].upper() != 'FAIL'):
        raise ValueError('invalid finish')
    return parts[0], len(parts) == 1


class PendingCommand:
    """Correlates a legacy ROS String completion with the current WS command."""
    def __init__(self):
        self.lock = threading.Lock()
        self.current = None

    def begin(self, msg, field):
        with self.lock:
            if self.current is not None:
                return False
            if not all(isinstance(msg.get(k), str) and msg[k] for k in (field, 'deliveryId', 'commandId')):
                return False
            self.current = (field, msg[field], msg['deliveryId'], msg['commandId'])
            return True

    def clear(self):
        with self.lock:
            self.current = None

    def finish(self, text):
        try:
            name, ok = parse_finish(text)
        except ValueError:
            return None
        with self.lock:
            if not self.current or self.current[1] != name:
                return None
            field, _, delivery_id, command_id = self.current
            self.current = None
            return {field: name, 'ok': ok, 'deliveryId': delivery_id, 'commandId': command_id}
