# 로봇 상태 토픽을 모아서 서버로 보내는 부분 (amr_client, arm_client 공용)
# 토픽이 없으면 해당 값은 안 보냄
#   /battery_state      sensor_msgs/BatteryState
#   /current_floor      std_msgs/Int32   (층수 인식 결과)
#   /elevator_direction std_msgs/String  (up, down, none)
#   /robot_fsm          std_msgs/String  (엘리베이터 대기, 버튼 조작 등 현재 상태)
#   /elevator_decision  std_msgs/String  (Gemini 탑승 판단: board, recheck, wait, stop)
# 카메라: camera_topic 파라미터 (CompressedImage)

import base64
import time
import math

from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import BatteryState, CompressedImage
from std_msgs.msg import Int32, String


class StatusForwarder:
    def __init__(self, node, link, camera_topic='', camera_max_fps=8.0, rate_hz=2.0):
        self.node = node
        self.link = link
        self.values = {}
        self.cam_period = 1.0 / max(0.5, camera_max_fps)
        self.last_cam = 0.0

        node.create_subscription(BatteryState, '/battery_state', self.on_battery, 10)
        node.create_subscription(Int32, '/current_floor', lambda m: self.set('floor', int(m.data)), 10)
        node.create_subscription(String, '/elevator_direction', self.on_elevator, 10)
        node.create_subscription(String, '/robot_fsm', lambda m: self.set('fsm', m.data.strip()), 10)
        node.create_subscription(String, '/elevator_decision', lambda m: self.set('decision', m.data.strip().lower()), 10)
        if camera_topic:
            node.create_subscription(CompressedImage, camera_topic, self.on_camera, qos_profile_sensor_data)
        node.create_timer(1.0 / max(0.2, rate_hz), self.send)

    def set(self, key, value):
        self.values[key] = value

    def on_battery(self, msg):
        p = msg.percentage
        if math.isfinite(p) and 0 <= p <= 1:
            self.set('battery', round(p * 100))

    def on_elevator(self, msg):
        d = msg.data.strip().lower()
        self.set('elevator', d if d in ('up', 'down') else 'none')

    def send(self):
        if self.values:
            if self.link.send({'type': 'robot_status', **self.values}):
                self.values.clear()

    def on_camera(self, msg):
        now = time.monotonic()
        if now - self.last_cam < self.cam_period or not self.link.connected:
            return
        self.last_cam = now
        self.link.send({'type': 'camera_frame',
                        'format': 'png' if 'png' in msg.format.lower() else 'jpeg',
                        'data': base64.b64encode(bytes(msg.data)).decode('ascii')})
