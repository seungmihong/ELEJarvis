# 메시지 형식

## 웹 화면 <-> 서버

접속 후 `{ "type": "hello", "role": "user" }` (관리자 `dev`, 하부 `amr`, 상부 `arm`)

| 방향 | type | 필드 |
|---|---|---|
| 화면 -> 서버 | request_delivery | building, room, recipient |
| 화면 -> 서버 | emergency_stop | |
| 관리자 -> 서버 | resume (confirmed: true), cancel_delivery, set_camera_url, add_notification, clear_notifications | |
| 서버 -> 화면 | state | status, active, robot, notifications, history, cameraUrl |
| 서버 -> 화면 | camera_frame | format, data (base64) |
| 서버 -> 화면 | ack, error | |

status: `waiting`, `delivering`, `completed`, `paused`
robot: `amr`, `arm` (연결 여부), `battery`, `floor`, `elevator`, `fsm`, `decision`

## 서버 <-> amr_client (하부)

| 방향 | type | 필드 | ROS2 |
|---|---|---|---|
| 서버 -> AMR | move_request | waypoint, deliveryId, commandId | /move_request (String) |
| 서버 -> AMR | emergency_stop / resume | | /emergency_stop (Bool) |
| AMR -> 서버 | move_finish | waypoint, ok, deliveryId, commandId | /move_finish (String, 실패면 `,FAIL`) |
| AMR -> 서버 | robot_status | battery, floor, elevator, fsm, decision | 상태 토픽 |
| AMR -> 서버 | camera_frame | format, data | camera_topic |

## 서버 <-> arm_client (상부)

| 방향 | type | 필드 | ROS2 |
|---|---|---|---|
| 서버 -> ARM | work_request | task (pickup, deliver), item, deliveryId, commandId | /work_request (String `pickup,box`) |
| 서버 -> ARM | work_cancel | | /work_cancel (Empty) |
| 서버 -> ARM | emergency_stop / resume | | /emergency_stop (Bool) |
| ARM -> 서버 | work_finish | task, ok, deliveryId, commandId | /work_finish (String `pickup`, 실패면 `,FAIL`) |
| ARM -> 서버 | robot_status, camera_frame | | |

## 배송 상태

```
IDLE -> TO_PICKUP -> PICKING -> TO_DEST -> DELIVERING -> RETURNING -> IDLE
         (2~3)       (4~5)      (6~7)       (8~9)        (10~12)
명시적 이동 실패: 제한된 재시도 후 STOPPED
작업 실패·시간 초과·연결 단절·취소·긴급정지: STOPPED
관리자 안전 확인 및 resume: 중단 배송 실패 기록 → IDLE (명령 재생 없음)
```

## Correlation and reconnect

- 각 로봇 역할은 한 WebSocket 연결만 허용한다. 서버는 등록 후 welcome을 전송한다.
- 완료 메시지는 요청과 같은 deliveryId 및 commandId, 정확한 waypoint/task, boolean ok를 포함해야 한다.
- 브리지는 현재 명령 하나를 보관해 ROS2 String 응답을 WebSocket ID에 매핑한다. 중단 시 보관 명령을 삭제한다.
- ROS2 String에는 ID가 없으므로 같은 이름의 지연 메시지까지 완전히 판별할 수는 없다. 실물 배치 시 ID를 포함한 Action/메시지 기반 변경이 필요하다.
- 재접속 시 STOPPED 상태면 정지 명령을 다시 전달한다. 관리자 resume은 양쪽 연결과 confirmed:true가 필요하다. 현장 확인 없이 해제하지 않는다.
- 역할 구분은 인증이 아니다. 실험용 격리 네트워크에서만 실행한다.
