# ELEJarvis | Indoor Multi-Floor Delivery Robot

**2026-1 Google × Ajou University AI융합캡스톤디자인 · Team ATOM**

ELEJarvis는 엘리베이터를 이용해 층간 이동과 물품 배송을 수행하는 실내 배송 로봇이다.
사용자용 웹에서 배송 정보를 입력하면 Node.js 서버가 하부 AMR과 상부 매니퓰레이터의 작업을 순차적으로 요청하고, 작업 결과와 로봇 상태를 WebSocket으로 전달한다.

프로젝트에서는 실제 로봇의 상·하부 하드웨어와 웹 시스템을 연결하고 주행 및 통합 코드 실행을 수행했다.

## My Contributions

- 사용자용 배송 웹과 관리자 관제 GUI 구현
- 건물·층·호수 선택, 배송 요청, 진행 상태, 카메라 및 알림 화면 구현
- Node.js 및 WebSocket 서버 통신 개발, 배송 요청·상태·완료 메시지 연동
- ROS2 백엔드 일부 개발 및 웹–ROS2 통신 인터페이스 연동
- 상·하부 로봇 통합 제어 흐름 구성 협업 및 실물 연동·주행 테스트 참여

ROS2 통신 구조와 AMR–로봇팔 순차 제어는 팀원들과 협업했다. AMR 주행·층간 이동 제어, 매니퓰레이터 기구학·제어, Gemini Vision 인식은 팀의 연계 개발 영역이다. 이 저장소는 웹, 서버, 통합 시퀀서와 ROS2 통신 브리지에 집중한다.

**Tech stack:** JavaScript · HTML · CSS · Node.js · Express · WebSocket · Python · ROS2

## 구조

```
휴대폰 웹 / 관리자 웹
        | WebSocket
웹 서버 + 통합 제어 (Node.js, :3000)     12단계 순서 제어, 배송 기록, 알림
        | WebSocket                      | WebSocket
amr_client (하부 Jetson Orin Nano)       arm_client (상부 Jetson Orin NX)
  /move_request, /move_finish              /work_request, /work_finish
  층, 엘리베이터 방향, 배터리, 탑승 판단     카메라, 상태
        |                                  |
AMR 관제 노드 (Nav2, 엘리베이터 탑승)        로봇팔 노드 (픽업, 전달, 버튼 조작)
```

- 서버가 배송 순서를 직접 관리하고, 하부와 상부는 각자 WebSocket 클라이언트로 서버에 붙습니다.
- 클라이언트는 서버 메시지를 ROS2 토픽으로 바꾸고, 완료 토픽을 다시 서버로 보냅니다.
- 웹소켓 통신은 별도 스레드에서 돌려서 ROS2 spin을 막지 않습니다.
- 각 단계는 현재 deliveryId·commandId와 일치하는 완료 메시지를 받은 뒤 다음 명령을 전송합니다.
- 연결이 끊기면 3초마다 다시 접속합니다.

## 배송 순서

| 단계 | 내용 | 토픽 |
|---|---|---|
| 1 | 배송 요청 | 웹 -> 서버 |
| 2 | 픽업 장소 이동 | /move_request `PICKUP` |
| 3 | 픽업 장소 도착 | /move_finish `PICKUP` |
| 4 | 물건 픽업 요청 | /work_request `pickup,box` |
| 5 | 픽업 완료 | /work_finish `pickup` |
| 6 | 목적지 이동 | /move_request `405` |
| 7 | 목적지 도착 | /move_finish `405` |
| 8 | 물건 전달 요청 | /work_request `deliver,box` |
| 9 | 전달 완료 | /work_finish `deliver` |
| 10 | AMR 복귀 | /move_request `HOME` |
| 11 | 복귀 완료 | /move_finish `HOME` |
| 12 | 전체 배송 완료 | 서버 -> 웹 |

- 실패는 완료 토픽 뒤에 `,FAIL`을 붙입니다 (예: `PICKUP,FAIL`, `pickup,FAIL`).
- 명시적인 이동 실패는 설정 횟수만큼 재시도합니다. 반복 실패, 로봇팔 실패, 통신 단절에는 양쪽에 정지 명령을 보내고 자동 복귀를 차단합니다.
- 단계마다 300초 안에 완료 메시지가 없으면 정지 상태로 전환합니다 (엘리베이터 대기 시간 고려).
- 긴급정지·취소 후 관리자 안전 확인 및 초기화를 거쳐 중단된 배송을 실패로 기록합니다. 이전 명령은 자동 재전송하지 않습니다.
- waypoint 이름은 `server/config.json`에서 바꿀 수 있습니다 (`roomFormat: "{building}_{room}"` 등).
- 하부에서 `/elevator_decision`(board, recheck, wait, stop)을 보내면 웹에 표시합니다. 혼잡(wait)이면 "다음 엘리베이터를 기다려요", 위험(stop)이면 "잠시 멈췄어요" 알림이 갑니다. 탑승 여부 결정 자체는 AMR 쪽에서 합니다.

## 폴더

```
server/                    웹 서버 + 통합 제어 (express, ws)
  config.json              waypoint 이름, 단계별 제한 시간
  src/sequencer.js         12단계 배송 순서
  src/server.js            WebSocket 연결 관리, 배송 요청 검사, 상태 전달
  src/buildings.js         건물별 층/호수 범위
  src/store.js             알림, 배송 기록 저장 (server/data/state.json)
web/
  index.html, js/app.js    사용자 화면 (휴대폰)
  developer.html, js/developer.js   관리자 화면
ros2_ws/src/elejarvis_bridge/
  amr_client.py            하부 Jetson: 서버 <-> AMR
  arm_client.py            상부 Jetson: 서버 <-> 로봇팔
  status.py                상태 토픽, 카메라 전달 (공용)
  ws_link.py               WebSocket 연결 (재접속)
scripts/test_robot.js      로봇 없이 테스트할 때 쓰는 가상 AMR, 로봇팔
docs/protocol.md           메시지 형식
```

## 실행

로봇 없이 테스트

```bash
cd server
npm ci
npm start                                       # 터미널 1: http://localhost:3000
# 터미널 2 (server 디렉터리)
node ../scripts/test_robot.js ws://localhost:3000/ws
```

- 사용자 화면: `http://localhost:3000/`
- 관리자 화면: `http://localhost:3000/developer`

로봇과 연결

```bash
# 웹 서버 (노트북 또는 Jetson)
cd server && npm ci
# 실제 배치 건물에 맞춰 설정 (격리된 실험용 LAN에서만)
HOST=0.0.0.0 BUILDING=연암관 npm start

# 하부 Jetson (Orin Nano)
cd ros2_ws && pip3 install websocket-client
colcon build --packages-select elejarvis_bridge && source install/setup.bash
ros2 launch elejarvis_bridge amr.launch.py server_url:=ws://<서버IP>:3000/ws

# 상부 Jetson (Orin NX)
cd ros2_ws && pip3 install websocket-client
colcon build --packages-select elejarvis_bridge && source install/setup.bash
ros2 launch elejarvis_bridge arm.launch.py server_url:=ws://<서버IP>:3000/ws
```

휴대폰, 서버, 두 Jetson을 같은 Wi-Fi에 연결합니다. 관리자 화면 위쪽에서 AMR, 로봇팔 연결 상태를 확인할 수 있습니다.

## 웹 화면

사용자 화면
- 처음 접속하면 이름, 건물(연암관/혜강관), 호수 입력 (브라우저에 저장)
- 메인: 로봇 상태, 엘리베이터 방향과 현재 층, 배송 진행 단계, 긴급 정지
- 건물 배치도: 층 선택 -> 호수 선택 -> 배송 정보 확인 -> 배송 시작
- 카메라: 로봇 카메라 영상 (ROS2 CompressedImage 토픽 또는 MJPEG 주소)
- 배송 알림, 배송 기록, 로봇 정보

관리자 화면
- 웹 서버, AMR, 로봇팔 연결 상태
- 배터리, 현재 층, 엘리베이터 방향, 로봇 FSM 상태, 엘리베이터 탑승 판단
- 현재 배송 12단계 진행과 단계별 시간
- 긴급정지, 관리자 안전 확인 후 초기화, 배송 취소, 테스트 배송 요청
- 알림 추가/삭제, 카메라 주소, 배송 기록, 로그

로봇 상태는 아래 토픽이 있으면 화면에 표시됩니다 (없어도 배송은 동작). 배터리, 층, 엘리베이터 방향, FSM은 하부 AMR 상태를 기준으로 표시하고, 탑승 판단은 상·하부에서 전달할 수 있습니다.

| 토픽 | 타입 | 화면 |
|---|---|---|
| /battery_state | sensor_msgs/BatteryState | 배터리 |
| /current_floor | std_msgs/Int32 | 현재 층 (층수 인식 결과) |
| /elevator_direction | std_msgs/String (up, down, none) | 엘리베이터 방향 |
| /robot_fsm | std_msgs/String | 로봇 상태 (엘리베이터 대기, 버튼 조작 등) |
| /elevator_decision | std_msgs/String (board, recheck, wait, stop) | 엘리베이터 탑승 판단 (Gemini) |

## Verification

```bash
# Node.js 18+ / 서버 및 실제 WebSocket 연결 테스트
cd server
npm ci
npm test

# 저장소 루트 / ROS2 없이 브리지 메시지 파싱 검사
python3 -m pytest ros2_ws/src/elejarvis_bridge/test
```

실제 로봇을 연결하지 않고 가상 AMR·ARM으로 12단계 배송, ID 일치 여부, 중복 연결, 요청 유효성 검사, 실패·타임아웃·정지·연결 단절, 카메라 프레임 중계를 검증할 수 있다.

## Deployment notes

- 기본 서버는 localhost에 바인딩된다. 실험용 LAN에서만 외부 바인딩을 사용하고, 실제 서비스에는 인증·접근 제어·TLS·개인정보 보호가 필요하다.
- 하부 내부 waypoint 매핑은 실물 주행 패키지와 일치해야 한다. 예를 들어 서버 HOME을 내부 C로 매핑하더라도 완료 토픽에는 서버가 요청한 HOME을 반환해야 한다. 동일 호수의 건물 간 충돌을 방지하려면 BUILDING을 지정하거나 양쪽에서 동일한 건물별 waypoint 형식을 사용한다.
- ROS2 String 토픽은 동일 waypoint의 오래된 응답을 완전히 구분할 수 없다. 실물 제어기에 작업 ID가 포함된 메시지 또는 Action 결과를 적용하여 end-to-end 검증하는 것이 필요하다.
- 소프트웨어 정지 명령은 물리적 E-stop을 대체하지 않는다. 실제 정지 확인, 제어기 interlock 및 서버 재시작 후 현장 복구 절차가 필요하다. 실물 Nav2 주행, IK 및 Gemini Vision 실행 노드는 별도 제어 패키지와 연동한다.
