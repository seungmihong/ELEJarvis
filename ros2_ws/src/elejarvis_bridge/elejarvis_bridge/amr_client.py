# 하부 Jetson(Orin Nano)에서 실행
# 서버 <-> AMR 관제 노드
#   서버 move_request    -> /move_request (String, waypoint: PICKUP, 405, HOME ...)
#   /move_finish         -> 서버 move_finish (String, waypoint, 실패면 "waypoint,FAIL")
#   서버 emergency_stop  -> /emergency_stop (Bool True), resume -> False
#   층, 엘리베이터 방향, 배터리, 상태 토픽 -> 서버 robot_status

import rclpy
from rclpy.node import Node
from std_msgs.msg import Bool, String

from .status import StatusForwarder
from .ws_link import WsLink, PendingCommand


class AmrClient(Node):
    def __init__(self):
        super().__init__('amr_client')
        self.declare_parameter('server_url', 'ws://127.0.0.1:3000/ws')
        self.declare_parameter('camera_topic', '')
        self.declare_parameter('camera_max_fps', 8.0)

        self.pub_move = self.create_publisher(String, '/move_request', 10)
        self.pub_estop = self.create_publisher(Bool, '/emergency_stop', 10)
        self.create_subscription(String, '/move_finish', self.on_move_finish, 10)

        self.pending = PendingCommand()
        url = self.get_parameter('server_url').value
        self.link = WsLink(url, 'amr', 'amr_client', self.on_server_message, logger=self.get_logger(), on_disconnect=self.on_disconnect)
        self.status = StatusForwarder(self, self.link, self.get_parameter('camera_topic').value,
                                      float(self.get_parameter('camera_max_fps').value))
        self.link.start()

    def on_server_message(self, msg):
        t = msg.get('type')
        if t == 'move_request':
            if not self.pending.begin(msg, 'waypoint'):
                self.get_logger().warn('Invalid or overlapping command')
                return
            self.pub_move.publish(String(data=msg['waypoint']))
            self.get_logger().info(f"/move_request {msg['waypoint']}")
        elif t == 'emergency_stop':
            self.on_disconnect()
            self.get_logger().warn('긴급정지')
        elif t == 'resume':
            self.pub_estop.publish(Bool(data=False))

    def on_disconnect(self):
        self.pending.clear()
        self.pub_estop.publish(Bool(data=True))

    def on_move_finish(self, msg):
        result = self.pending.finish(msg.data)
        if result:
            self.link.send({'type': 'move_finish', **result})
        else:
            self.get_logger().warn('Ignoring unmatched completion')

    def destroy_node(self):
        self.link.stop()
        super().destroy_node()


def main(args=None):
    rclpy.init(args=args)
    node = AmrClient()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
