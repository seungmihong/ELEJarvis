'use strict';

// 건물별 층, 호수 범위 (웹 화면과 같은 기준)
const BUILDINGS = {
  연암관: { floors: [1, 8], rooms: 10, roomFloors: [1, 8] },
  혜강관: { floors: [1, 7], rooms: 11, roomFloors: [2, 7] }, // 1층은 출발지만
};

const ORIGIN = '1층 택배 보관소';

// '405', '405호' -> { floor: 4, room: '405' }, 범위 밖이면 null
function parseRoom(building, value) {
  const b = BUILDINGS[building];
  if (!b) return null;
  const digits = String(value || '').trim().replace(/호$/, '');
  if (!/^\d{3}$/.test(digits)) return null;
  const floor = Number(digits[0]);
  const num = Number(digits.slice(1));
  if (floor < b.roomFloors[0] || floor > b.roomFloors[1]) return null;
  if (num < 1 || num > b.rooms) return null;
  return { floor, room: digits };
}

module.exports = { BUILDINGS, ORIGIN, parseRoom };
