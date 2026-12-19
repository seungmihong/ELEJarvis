'use strict';

// waypoint 이름 등은 server/config.json 에서 변경
const fs = require('fs');
const path = require('path');
const { createServer } = require('./server');

const cfgFile = path.join(__dirname, '..', 'config.json');
const cfg = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : {};

const server = createServer({
  allowedBuilding: process.env.BUILDING || cfg.allowedBuilding || "",
  host: process.env.HOST || cfg.host || "127.0.0.1",
  port: Number(process.env.PORT || cfg.port || 3000),
  sequencer: {
    pickup: cfg.pickupWaypoint,
    home: cfg.homeWaypoint,
    roomFormat: cfg.roomFormat,
    moveRetries: cfg.moveRetries,
    stepTimeoutMs: (cfg.stepTimeoutSec || 300) * 1000,
  },
});
server.listen();

process.on('SIGINT', async () => {
  await server.close();
  process.exit(0);
});
