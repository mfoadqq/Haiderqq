const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    const filePath = path.join(__dirname, 'index.html');
    fs.readFile(filePath, (err, content) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Error loading index.html');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(content);
    });
  } else {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
});

const wss = new WebSocket.Server({ server });
const rooms = new Map();

function getRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, {
      players: new Map(),
      bullets: []
    });
  }
  return rooms.get(roomId);
}

function sendTo(ws, data) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function broadcastRoom(room, data, excludeId = null) {
  const payload = JSON.stringify(data);
  for (const [id, p] of room.players.entries()) {
    if (id !== excludeId && p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(payload);
    }
  }
}

let nextPlayerId = 1;
let nextBulletId = 1;

wss.on('connection', (ws) => {
  const playerId = String(nextPlayerId++);
  let currentRoomId = 'arena1';
  let currentRoom = getRoom(currentRoomId);

  const colors = ['#38bdf8', '#f97316', '#4ade80', '#f43f5e'];
  const spawnIndex = currentRoom.players.size;
  const spawnX = spawnIndex === 0 ? -8 : 8;
  const spawnZ = spawnIndex === 0 ? -8 : 8;

  const player = {
    id: playerId,
    ws,
    x: spawnX,
    y: 1,
    z: spawnZ,
    rotY: spawnIndex === 0 ? Math.PI * 0.75 : -Math.PI * 0.25,
    hp: 100,
    score: 0,
    color: colors[spawnIndex % colors.length]
  };

  currentRoom.players.set(playerId, player);

  const existingPlayers = [];
  for (const [id, p] of currentRoom.players.entries()) {
    if (id !== playerId) {
      existingPlayers.push({
        id: p.id,
        x: p.x,
        y: p.y,
        z: p.z,
        rotY: p.rotY,
        hp: p.hp,
        score: p.score,
        color: p.color
      });
    }
  }

  sendTo(ws, {
    type: 'init',
    id: player.id,
    room: currentRoomId,
    player: {
      id: player.id,
      x: player.x,
      y: player.y,
      z: player.z,
      rotY: player.rotY,
      hp: player.hp,
      score: player.score,
      color: player.color
    },
    players: existingPlayers
  });

  broadcastRoom(currentRoom, {
    type: 'player_joined',
    player: {
      id: player.id,
      x: player.x,
      y: player.y,
      z: player.z,
      rotY: player.rotY,
      hp: player.hp,
      score: player.score,
      color: player.color
    }
  }, playerId);

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'move') {
      if (typeof msg.x === 'number' && typeof msg.z === 'number') {
        player.x = Math.max(-24, Math.min(24, msg.x));
        player.z = Math.max(-24, Math.min(24, msg.z));
      }
      if (typeof msg.rotY === 'number') {
        player.rotY = msg.rotY;
      }
      broadcastRoom(currentRoom, {
        type: 'player_move',
        id: player.id,
        x: player.x,
        z: player.z,
        rotY: player.rotY
      }, playerId);
    } else if (msg.type === 'shoot') {
      const dx = typeof msg.dx === 'number' ? msg.dx : Math.sin(player.rotY);
      const dz = typeof msg.dz === 'number' ? msg.dz : Math.cos(player.rotY);
      const len = Math.hypot(dx, dz) || 1;
      const vx = dx / len;
      const vz = dz / len;

      const bullet = {
        id: String(nextBulletId++),
        ownerId: player.id,
        x: player.x + vx * 1.4,
        y: 1.1,
        z: player.z + vz * 1.4,
        vx,
        vz,
        createdAt: Date.now()
      };

      currentRoom.bullets.push(bullet);
      broadcastRoom(currentRoom, {
        type: 'bullet_spawn',
        bullet
      });
    }
  });

  ws.on('close', () => {
    currentRoom.players.delete(playerId);
    broadcastRoom(currentRoom, {
      type: 'player_left',
      id: playerId
    });
  });
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    const activeBullets = [];
    for (const b of room.bullets) {
      if (now - b.createdAt > 2500) continue;

      b.x += b.vx * 1.1;
      b.z += b.vz * 1.1;

      if (Math.abs(b.x) > 25 || Math.abs(b.z) > 25) continue;

      let hit = false;
      for (const [targetId, target] of room.players.entries()) {
        if (targetId === b.ownerId) continue;
        const dist = Math.hypot(target.x - b.x, target.z - b.z);
        if (dist < 1.35) {
          hit = true;
          target.hp = Math.max(0, target.hp - 25);

          const shooter = room.players.get(b.ownerId);
          if (shooter) {
            shooter.score += target.hp === 0 ? 100 : 25;
          }

          broadcastRoom(room, {
            type: 'player_hit',
            targetId: target.id,
            shooterId: b.ownerId,
            hp: target.hp,
            shooterScore: shooter ? shooter.score : 0
          });

          if (target.hp === 0) {
            target.hp = 100;
            target.x = (Math.random() - 0.5) * 32;
            target.z = (Math.random() - 0.5) * 32;
            broadcastRoom(room, {
              type: 'player_respawn',
              id: target.id,
              x: target.x,
              z: target.z,
              hp: target.hp
            });
          }
          break;
        }
      }

      if (!hit) {
        activeBullets.push(b);
      }
    }
    room.bullets = activeBullets;
  }
}, 30);

server.listen(PORT, () => {
  console.log(`3D Shooter server running on port ${PORT}`);
});
