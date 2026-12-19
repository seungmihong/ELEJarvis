# ELEJarvis | Indoor Multi-Floor Delivery Robot

**2026-1 Google × Ajou University AI융합캡스톤디자인 · Team ATOM**

엘리베이터를 이용해 층간 이동과 물품 배송을 수행하는 실내 배송 로봇. 웹에서 배송을 요청하면 하부 AMR과 상부 매니퓰레이터가 순차적으로 작업하며, 진행 상황을 실시간으로 확인할 수 있다.

## My Contributions

- 사용자용 배송 웹 및 관리자 관제 GUI 개발
- 건물·층·호수 선택, 배송 요청, 카메라 및 알림 기능 구현
- Node.js / WebSocket 서버 통신 및 ROS2 백엔드 일부 개발
- 상·하부 로봇의 작업 순서와 상태 메시지 연동
- 실물 로봇 연동 및 통합 주행 테스트 참여

AMR 자율주행, 매니퓰레이터 제어 및 Gemini Vision 인식은 팀원들과 협업한 시스템 구성이다.

**Tech Stack:** JavaScript · HTML · CSS · Node.js · Express · WebSocket · Python · ROS2

## System Architecture

```mermaid
flowchart TD
    W[사용자 웹 / 관리자 웹] <-->|WebSocket| S[Node.js Server]
    S <-->|WebSocket| A[하부 Jetson Orin Nano]
    S <-->|WebSocket| B[상부 Jetson Orin NX]
    A <-->|ROS2| N[AMR / Nav2]
    B <-->|ROS2| M[Manipulator]
```

서버에서 배송 순서를 관리하고 각 Jetson의 ROS2 브리지에서 이동·작업 명령과 완료 메시지를 주고받는다.

## Delivery Workflow

| 단계 | 작업 | ROS2 Topic |
|---|---|---|
| 1 | 배송 요청 | Web → Server |
| 2 | 픽업 장소 이동 | `/move_request` |
| 3 | 픽업 장소 도착 | `/move_finish` |
| 4 | 물품 픽업 요청 | `/work_request` |
| 5 | 픽업 완료 | `/work_finish` |
| 6 | 목적지 이동 | `/move_request` |
| 7 | 목적지 도착 | `/move_finish` |
| 8 | 물품 전달 요청 | `/work_request` |
| 9 | 전달 완료 | `/work_finish` |
| 10 | AMR 복귀 | `/move_request` |
| 11 | 복귀 완료 | `/move_finish` |
| 12 | 배송 완료 | Server → Web |

작업 완료 메시지를 받은 후 다음 단계로 넘어가며, 배송 ID와 명령 ID로 서버 측 응답을 확인한다. 통신이 끊기거나 작업이 반복해서 실패하면 배송을 중단한다.

## Web Interface

| 사용자 화면 | 관리자 화면 |
|---|---|
| 건물·층·호수 선택 | AMR 및 로봇팔 연결 상태 |
| 배송 요청 및 진행 상황 | 12단계 배송 현황 |
| 카메라 영상 | 배터리·층수·로봇 상태 |
| 배송 알림 및 기록 | 배송 취소·정지·테스트 요청 |

## Repository

```
ELEJarvis/
├── web/                      # 사용자 및 관리자 화면
├── server/                   # WebSocket 서버 및 배송 시퀀서
│   ├── config.json
│   └── src/
│       ├── server.js
│       ├── sequencer.js
│       ├── buildings.js
│       └── store.js
├── ros2_ws/src/elejarvis_bridge/
│   ├── elejarvis_bridge/      # AMR 및 ARM 통신 노드
│   └── launch/
├── scripts/                  # 로봇 통신 테스트
└── docs/protocol.md          # 메시지 및 토픽 규격
```

## Run

### Web Server

```bash
cd server
npm ci
npm start
```

- 사용자 웹: http://localhost:3000/
- 관리자 웹: http://localhost:3000/developer

### Robot Connection

서버와 상·하부 Jetson을 같은 실험용 LAN에 연결한다.

```bash
# Server
HOST=0.0.0.0 BUILDING=연암관 npm start

# Jetson (ros2_ws)
pip3 install websocket-client
colcon build --packages-select elejarvis_bridge
source install/setup.bash

# 하부 Jetson
ros2 launch elejarvis_bridge amr.launch.py server_url:=ws://<서버IP>:3000/ws

# 상부 Jetson
ros2 launch elejarvis_bridge arm.launch.py server_url:=ws://<서버IP>:3000/ws
```

주행 waypoint는 `server/config.json`에서 설정하고, ROS2 완료 응답은 요청한 waypoint 이름과 일치시킨다. 실물 구동 시 별도 AMR·매니퓰레이터 제어 노드와 물리적 비상정지 장치를 사용한다.

## Test

```bash
# server 디렉터리
npm test
node ../scripts/test_robot.js ws://localhost:3000/ws

# 저장소 루트
python3 -m pytest ros2_ws/src/elejarvis_bridge/test
```

로봇 연결 없이도 가상 AMR과 ARM으로 배송 순서 및 WebSocket 통신을 확인할 수 있다.

[ROS2 / WebSocket Protocol](docs/protocol.md)
