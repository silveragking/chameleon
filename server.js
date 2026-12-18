const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { PACKS, TOPICS } = require('./words');

const PORT = process.env.PORT || 3000;
const COUNTDOWN_MS = Number(process.env.COUNTDOWN_MS) || 3500;
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 12;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (_req, res) => res.send('ok'));

const server = http.createServer(app);
const io = new Server(server);

/** code -> room */
const rooms = new Map();

const rand = (n) => crypto.randomInt(n);
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const clean = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function newCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[rand(letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function createRoom() {
  const room = {
    code: newCode(),
    hostId: null,
    players: new Map(), // playerId -> { id, name, socketId, connected, score }
    phase: 'lobby', // lobby | countdown | clues | voting | guessing | results
    settings: { topic: 'Random', fakerSeesTopic: true, spicy: true },
    round: null,
    roundNo: 0,
    timer: null,
    lastFaker: null,
    usedTopics: new Set(), // topics already played, so Random doesn't repeat until they run out
  };
  rooms.set(room.code, room);
  return room;
}

const connectedPlayers = (room) => [...room.players.values()].filter((p) => p.connected);
const inRound = (room, id) => room.round && room.round.playerIds.includes(id);
const activeVoters = (room) =>
  room.round ? room.round.playerIds.filter((id) => room.players.get(id)?.connected) : [];

function ensureHost(room) {
  const host = room.players.get(room.hostId);
  if (host && host.connected) return;
  const next = connectedPlayers(room)[0];
  if (next) room.hostId = next.id;
}

function viewFor(room, playerId) {
  const r = room.round;
  const me = room.players.get(playerId);
  const view = {
    code: room.code,
    me: playerId,
    isHost: room.hostId === playerId,
    hostId: room.hostId,
    phase: room.phase,
    roundNo: room.roundNo,
    settings: room.settings,
    packs: Object.fromEntries(Object.entries(PACKS).map(([name, topics]) => [name, Object.keys(topics)])),
    minPlayers: MIN_PLAYERS,
    players: [...room.players.values()].map((p) => ({
      id: p.id, name: p.name, connected: p.connected, score: p.score,
      inRound: inRound(room, p.id),
      voted: !!(r && r.votes[p.id]),
    })),
  };
  if (!me) return view;
  if (room.phase === 'countdown') view.countdownMs = Math.max(0, room.countdownEndsAt - Date.now());

  if (r && room.phase !== 'lobby' && room.phase !== 'countdown') {
    const playing = inRound(room, playerId);
    const isFaker = r.fakerId === playerId;
    const revealAll = room.phase === 'results';
    view.round = {
      playing,
      isFaker: playing ? isFaker : false,
      topic: !playing || !isFaker || room.settings.fakerSeesTopic || revealAll ? r.topic : null,
      words: !playing || !isFaker || room.settings.fakerSeesTopic || revealAll ? r.words : null,
      secret: (playing && !isFaker) || revealAll ? r.secret : null,
      order: r.order,
      myVote: r.votes[playerId] || null,
      votesIn: Object.keys(r.votes).length,
      votersNeeded: activeVoters(room).length,
      accusedId: r.accusedId ?? null,
    };
    if (room.phase === 'guessing' || revealAll) {
      view.round.tally = r.tally;
      view.round.votes = r.votes;
      view.round.fakerId = r.fakerId;
      // during guessing the faker must see the grid to pick from, even if topic was hidden
      if (room.phase === 'guessing' && isFaker) {
        view.round.topic = r.topic;
        view.round.words = r.words;
      }
    }
    if (revealAll) {
      view.round.outcome = r.outcome;
      view.round.guess = r.guess;
      view.round.points = r.points;
    }
  }
  return view;
}

function broadcast(room) {
  for (const p of room.players.values()) {
    if (p.connected && p.socketId) io.to(p.socketId).emit('state', viewFor(room, p.id));
  }
}

// 'Random' = any topic, 'Random:<pack>' = any topic in that pack, otherwise a fixed topic name.
function isValidTopicSetting(t) {
  if (t === 'Random') return true;
  if (t.startsWith('Random:')) return t.slice(7) in PACKS;
  return t in TOPICS;
}

function pickTopic(room) {
  const t = room.settings.topic;
  if (t in TOPICS) return t;
  let pool;
  if (t.startsWith('Random:') && PACKS[t.slice(7)]) pool = Object.keys(PACKS[t.slice(7)]);
  else {
    pool = Object.entries(PACKS)
      .filter(([name]) => room.settings.spicy || name !== 'Spicy')
      .flatMap(([, topics]) => Object.keys(topics));
  }
  let fresh = pool.filter((name) => !room.usedTopics.has(name));
  if (!fresh.length) {
    // every topic in this pool has been played: start over, but never repeat the one just played
    pool.forEach((name) => room.usedTopics.delete(name));
    fresh = pool.filter((name) => name !== room.lastTopic);
    if (!fresh.length) fresh = pool;
  }
  const topic = fresh[rand(fresh.length)];
  room.usedTopics.add(topic);
  room.lastTopic = topic;
  return topic;
}

function startRound(room) {
  const players = connectedPlayers(room);
  if (players.length < MIN_PLAYERS) return `Need at least ${MIN_PLAYERS} players`;
  const topic = pickTopic(room);
  const words = TOPICS[topic];
  const ids = players.map((p) => p.id);
  // avoid giving the same person the faker role twice in a row when possible
  const pool = ids.length > 1 ? ids.filter((id) => id !== room.lastFaker) : ids;
  const fakerId = pool[rand(pool.length)];
  room.lastFaker = fakerId;
  room.roundNo += 1;
  room.round = {
    topic,
    words,
    secret: words[rand(words.length)],
    fakerId,
    playerIds: ids,
    order: shuffle(ids),
    votes: {},
  };
  room.phase = 'countdown';
  room.countdownEndsAt = Date.now() + COUNTDOWN_MS;
  clearTimeout(room.timer);
  room.timer = setTimeout(() => {
    if (room.phase !== 'countdown') return;
    room.phase = 'clues';
    broadcast(room);
  }, COUNTDOWN_MS);
  return null;
}

function tallyVotes(room) {
  const r = room.round;
  const tally = {};
  for (const target of Object.values(r.votes)) tally[target] = (tally[target] || 0) + 1;
  r.tally = tally;
  const max = Math.max(0, ...Object.values(tally));
  const top = Object.keys(tally).filter((id) => tally[id] === max);
  r.accusedId = top.length === 1 ? top[0] : null; // a tie means nobody is accused
  if (r.accusedId === r.fakerId) {
    room.phase = 'guessing';
  } else {
    finishRound(room, r.accusedId ? 'wrong-accused' : 'tie');
  }
}

function finishRound(room, outcome) {
  const r = room.round;
  r.outcome = outcome;
  const points = {};
  const give = (id, n) => {
    const p = room.players.get(id);
    if (!p) return;
    p.score += n;
    points[id] = (points[id] || 0) + n;
  };
  if (outcome === 'caught') {
    // faker caught and missed the word: everyone else scores
    r.playerIds.filter((id) => id !== r.fakerId).forEach((id) => give(id, 2));
  } else if (outcome === 'escaped-guess') {
    give(r.fakerId, 1);
  } else {
    // tie or wrong person accused: faker gets away with it
    give(r.fakerId, 2);
  }
  r.points = points;
  room.phase = 'results';
}

function removePlayer(room, playerId) {
  room.players.delete(playerId);
  if (room.round) {
    delete room.round.votes[playerId];
    for (const [voter, target] of Object.entries(room.round.votes)) {
      if (target === playerId) delete room.round.votes[voter];
    }
    if (room.round.fakerId === playerId && ['countdown', 'clues', 'voting', 'guessing'].includes(room.phase)) {
      // the faker left; abandon the round
      clearTimeout(room.timer);
      room.phase = 'lobby';
      room.round = null;
    }
  }
  if (room.players.size === 0) {
    clearTimeout(room.timer);
    rooms.delete(room.code);
    return;
  }
  ensureHost(room);
  maybeFinishVoting(room);
}

function maybeFinishVoting(room) {
  if (room.phase !== 'voting') return;
  const voters = activeVoters(room);
  if (voters.length && voters.every((id) => room.round.votes[id])) tallyVotes(room);
}

io.on('connection', (socket) => {
  let room = null;
  let playerId = null;

  const fail = (msg) => socket.emit('toast', msg);
  const hostOnly = () => {
    if (!room || room.hostId !== playerId) {
      fail('Only the host can do that');
      return false;
    }
    return true;
  };

  function attach(r, id, name) {
    room = r;
    playerId = id;
    let p = r.players.get(id);
    if (!p) {
      p = { id, name, socketId: socket.id, connected: true, score: 0 };
      r.players.set(id, p);
    } else {
      // reconnecting: kick any stale socket for the same player
      if (p.socketId && p.socketId !== socket.id) io.sockets.sockets.get(p.socketId)?.disconnect(true);
      p.socketId = socket.id;
      p.connected = true;
      if (name) p.name = name;
    }
    clearTimeout(p.dropTimer);
    socket.join(r.code);
    ensureHost(r);
    socket.emit('joined', { code: r.code, playerId: id });
    broadcast(r);
  }

  socket.on('create', ({ name, playerId: pid } = {}) => {
    name = clean(name, 16);
    if (!name) return fail('Enter your name');
    const r = createRoom();
    const id = clean(pid, 40) || crypto.randomUUID();
    r.hostId = id;
    attach(r, id, name);
  });

  socket.on('join', ({ code, name, playerId: pid } = {}) => {
    code = clean(code, 4).toUpperCase();
    name = clean(name, 16);
    const r = rooms.get(code);
    if (!r) return fail(`No game with code ${code || '?'}`);
    const id = clean(pid, 40) || crypto.randomUUID();
    const existing = r.players.get(id);
    if (!existing) {
      if (!name) return fail('Enter your name');
      if (r.players.size >= MAX_PLAYERS) return fail('That game is full');
      if ([...r.players.values()].some((p) => p.name.toLowerCase() === name.toLowerCase())) {
        return fail('Someone already has that name');
      }
    }
    attach(r, id, name || existing.name);
  });

  socket.on('settings', (s = {}) => {
    if (!hostOnly() || room.phase !== 'lobby' && room.phase !== 'results') return;
    if (typeof s.topic === 'string' && isValidTopicSetting(s.topic)) room.settings.topic = s.topic;
    if (typeof s.fakerSeesTopic === 'boolean') room.settings.fakerSeesTopic = s.fakerSeesTopic;
    if (typeof s.spicy === 'boolean') room.settings.spicy = s.spicy;
    broadcast(room);
  });

  socket.on('start', () => {
    if (!hostOnly()) return;
    if (!['lobby', 'results'].includes(room.phase)) return;
    const err = startRound(room);
    if (err) return fail(err);
    broadcast(room);
  });

  socket.on('startVoting', () => {
    if (!hostOnly() || room.phase !== 'clues') return;
    room.phase = 'voting';
    broadcast(room);
  });

  socket.on('vote', ({ targetId } = {}) => {
    if (!room || room.phase !== 'voting' || !inRound(room, playerId)) return;
    if (targetId === playerId) return fail("You can't vote for yourself");
    if (!inRound(room, targetId)) return;
    room.round.votes[playerId] = targetId;
    maybeFinishVoting(room);
    broadcast(room);
  });

  socket.on('forceTally', () => {
    if (!hostOnly() || room.phase !== 'voting') return;
    if (!Object.keys(room.round.votes).length) return fail('No votes yet');
    tallyVotes(room);
    broadcast(room);
  });

  socket.on('guess', ({ word } = {}) => {
    if (!room || room.phase !== 'guessing' || room.round.fakerId !== playerId) return;
    const r = room.round;
    r.guess = clean(word, 40);
    finishRound(room, norm(r.guess) === norm(r.secret) ? 'escaped-guess' : 'caught');
    broadcast(room);
  });

  socket.on('toLobby', () => {
    if (!hostOnly()) return;
    clearTimeout(room.timer);
    room.phase = 'lobby';
    room.round = null;
    broadcast(room);
  });

  socket.on('resetScores', () => {
    if (!hostOnly()) return;
    for (const p of room.players.values()) p.score = 0;
    broadcast(room);
  });

  socket.on('kick', ({ targetId } = {}) => {
    if (!hostOnly() || targetId === playerId) return;
    const target = room.players.get(targetId);
    if (!target) return;
    if (target.socketId) io.to(target.socketId).emit('kicked');
    const r = room;
    removePlayer(r, targetId);
    if (rooms.has(r.code)) broadcast(r);
  });

  socket.on('leave', () => {
    if (!room) return;
    const r = room;
    socket.leave(r.code);
    removePlayer(r, playerId);
    room = null;
    playerId = null;
    if (rooms.has(r.code)) broadcast(r);
  });

  socket.on('disconnect', () => {
    if (!room) return;
    const r = room;
    const p = r.players.get(playerId);
    if (!p || p.socketId !== socket.id) return;
    p.connected = false;
    ensureHost(r);
    maybeFinishVoting(r);
    // forget players who stay gone for 10 minutes
    const id = playerId;
    p.dropTimer = setTimeout(() => {
      const still = r.players.get(id);
      if (still && !still.connected) {
        removePlayer(r, id);
        if (rooms.has(r.code)) broadcast(r);
      }
    }, 10 * 60 * 1000);
    p.dropTimer.unref?.();
    broadcast(r);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Blend In is running on port ${PORT}`);
    for (const nets of Object.values(os.networkInterfaces())) {
      for (const n of nets || []) {
        if (n.family === 'IPv4' && !n.internal) console.log(`  Phones on your Wi-Fi: http://${n.address}:${PORT}`);
      }
    }
    console.log(`  This computer:        http://localhost:${PORT}`);
  });
}

module.exports = { server, io, rooms };
