'use strict';

// 알림, 배송 기록 저장 (data/state.json)
const fs = require('fs');
const path = require('path');

class Store {
  constructor(file) {
    this.file = file;
    this.data = { notifications: [], history: [], cameraUrl: '' };
    if (file && fs.existsSync(file)) {
      try {
        Object.assign(this.data, JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch (e) {
        console.log('state.json 읽기 실패, 새로 시작:', e.message);
      }
    }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 2));
    fs.renameSync(this.file + '.tmp', this.file);
  }

  addNotification(text, kind, delivery) {
    this.data.notifications.unshift({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      text,
      kind: kind || 'custom',
      building: delivery ? delivery.building : null,
      destination: delivery ? `${delivery.room}호` : null,
      at: new Date().toISOString(),
    });
    this.data.notifications = this.data.notifications.slice(0, 50);
    this.save();
  }

  addHistory(record) {
    this.data.history.unshift(record);
    this.data.history = this.data.history.slice(0, 100);
    this.save();
  }

  clearNotifications() {
    this.data.notifications = [];
    this.save();
  }

  setCameraUrl(url) {
    this.data.cameraUrl = url;
    this.save();
  }
}

module.exports = { Store };
