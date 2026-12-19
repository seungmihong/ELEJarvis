# 상부 Jetson(Orin NX)에서 실행
# 서버 <-> 로봇팔 노드
#   서버 work_request    -> /work_request (String, "pickup,box" / "deliver,box")
#   /work_finish         -> 서버 work_finish (String, "pickup" / "deliver", 실패면 ",FAIL")
#   서버 work_cancel     -> /work_cancel (Empty)
#   서버 emergency_stop  -> /emergency_stop (Bool True), resume -> False
#   상부에서 나오는 상태 토픽(엘리베이터 판단 등), 카메라 -> 서버

import rclpy
from rclpy.node import Node
from std_msgs.msg import Bool, Empty, String

from .status import StatusForwarder
from .ws_link import WsLink, PendingCommand


class ArmClient(Node):
    def __init__(self):
        super().__init__('arm_client')
        self.declare_parameter('server_url', 'ws://127.0.0.1:3000/ws')
        self.declare_parameter('camera_topic', '')
        self.declare_parameter('camera_max_fps', 8.0)

        self.pub_work = self.create_publisher(String, '/work_request', 10)
        self.pub_cancel = self.create_publisher(Empty, '/work_cancel', 10)
        self.pub_estop = self.create_publisher(Bool, '/emergency_stop', 10)
        self.create_subscription(String, '/work_finish', self.on_work_finish, 10)

        self.pending = PendingCommand()
        url = self.get_parameter('server_url').value
        self.link = WsLink(url, 'arm', 'arm_client', self.on_server_message, logger=self.get_logger(), on_disconnect=self.on_disconnect)
        self.status = StatusForwarder(self, self.link, self.get_parameter('camera_topic').value,
                                      float(self.get_parameter('camera_max_fps').value))
        self.link.start()

    def on_server_message(self, msg):
        t = msg.get('type')
        if t == 'work_request':
            if not self.pending.begin(msg, 'task'):
                self.get_logger().warn('Invalid or overlapping command')
                return
            payload = f"{msg['task']},{msg.get('item') or 'box'}"
            self.pub_work.publish(String(data=payload))
            self.get_logger().info(f'/work_request {payload}')
        elif t == 'work_cancel':
            self.pending.clear()
            self.pub_cancel.publish(Empty())
        elif t == 'emergency_stop':
            self.on_disconnect()
            self.get_logger().warn('긴급정지')
        elif t == 'resume':
            self.pub_estop.publish(Bool(data=False))

    def on_disconnect(self):
        self.pending.clear()
        self.pub_estop.publish(Bool(data=True))

    def on_work_finish(self, msg):
        result = self.pending.finish(msg.data)
        if result:
            self.link.send({'type': 'work_finish', **result})
        else:
            self.get_logger().warn('Ignoring unmatched completion')

    def destroy_node(self):
        self.link.stop()
        super().destroy_node()


def main(args=None):
    rclpy.init(args=args)
    node = ArmClient()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
