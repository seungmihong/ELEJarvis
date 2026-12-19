# ros2 launch elejarvis_bridge arm.launch.py server_url:=ws://<서버IP>:3000/ws
import os

from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def generate_launch_description():
    cfg = os.path.join(get_package_share_directory('elejarvis_bridge'), 'config', 'clients.yaml')
    return LaunchDescription([
        DeclareLaunchArgument('server_url', default_value='ws://127.0.0.1:3000/ws'),
        Node(
            package='elejarvis_bridge', executable='arm_client', name='arm_client', output='screen',
            parameters=[cfg, {'server_url': LaunchConfiguration('server_url')}],
        ),
    ])
