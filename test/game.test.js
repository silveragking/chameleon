const test = require('node:test');
const assert = require('node:assert');
const { io: Client } = require('socket.io-client');
const { server, io } = require('../server');

let url;
test.before(() => new Promise((r) => server.listen(0, () => { url = `http://localhost:${server.address().port}`; r(); })));
test.after(() => new Promise((r) => io.close(() => r())));

function phone(name) {
  const s = Client(url, { forceNew: true, transports: ['websocket'] });
  const p = { s, name, state: null, id: `id-${name}`, toasts: [] };
  s.on('state', (st) => { p.state = st; });
  s.on('toast', (m) => p.toasts.push(m));
  return p;
}
const until = async (fn, ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error('timed out');
};

async function party(names) {
  const ps = names.map(phone);
  ps[0].s.emit('create', { name: ps[0].name, playerId: ps[0].id });
  await until(() => ps[0].state);
  const code = ps[0].state.code;
  for (const p of ps.slice(1)) p.s.emit('join', { code, name: p.name, playerId: p.id });
  await until(() => ps.every((p) => p.state && p.state.players.length === ps.length));
  return ps;
}

async function dealRound(ps) {
  const round = ps[0].state.roundNo + 1;
  ps[0].s.emit('start');
  await until(() => ps.every((p) => p.state.phase === 'countdown'));
  await until(() => ps.every((p) => p.state.phase === 'clues' && p.state.roundNo === round));
  return { mimic: ps.find((p) => p.state.round.isMimic), others: ps.filter((p) => !p.state.round.isMimic) };
}

test('one mimic, everyone else sees the same secret word', async () => {
  const ps = await party(['Ann', 'Ben', 'Cat', 'Dan']);
  const { mimic, others } = await dealRound(ps);
  assert.ok(mimic);
  assert.equal(others.length, 3);
  assert.equal(mimic.state.round.secret, null, 'mimic must not get the secret');
  const secret = others[0].state.round.secret;
  assert.ok(secret);
  for (const o of others) assert.equal(o.state.round.secret, secret);
  assert.equal(mimic.state.round.topic, others[0].state.round.topic);
  ps.forEach((p) => p.s.close());
});

test('caught mimic who guesses wrong gives everyone else points', async () => {
  const ps = await party(['Ann', 'Ben', 'Cat', 'Dan']);
  const { mimic, others } = await dealRound(ps);
  ps[0].s.emit('startVoting');
  await until(() => ps.every((p) => p.state.phase === 'voting'));
  for (const o of others) o.s.emit('vote', { targetId: mimic.id });
  mimic.s.emit('vote', { targetId: others[0].id });
  await until(() => ps.every((p) => p.state.phase === 'guessing'));
  const secret = others[0].state.round.secret;
  const wrong = mimic.state.round.words.find((w) => w !== secret);
  mimic.s.emit('guess', { word: wrong });
  await until(() => ps.every((p) => p.state.phase === 'results'));
  assert.equal(mimic.state.round.outcome, 'caught');
  assert.equal(mimic.state.round.secret, secret, 'secret revealed at the end');
  for (const o of others) assert.equal(o.state.players.find((x) => x.id === o.id).score, 2);
  assert.equal(ps[0].state.players.find((x) => x.id === mimic.id).score, 0);
  ps.forEach((p) => p.s.close());
});

test('caught mimic who guesses right steals a point; wrong accusation lets mimic escape', async () => {
  const ps = await party(['Ann', 'Ben', 'Cat']);
  let { mimic, others } = await dealRound(ps);
  ps[0].s.emit('startVoting');
  await until(() => ps.every((p) => p.state.phase === 'voting'));
  for (const o of others) o.s.emit('vote', { targetId: mimic.id });
  mimic.s.emit('vote', { targetId: others[0].id });
  await until(() => mimic.state.phase === 'guessing');
  mimic.s.emit('guess', { word: others[0].state.round.secret.toUpperCase() });
  await until(() => ps.every((p) => p.state.phase === 'results'));
  assert.equal(ps[0].state.round.outcome, 'escaped-guess');
  assert.equal(ps[0].state.players.find((x) => x.id === mimic.id).score, 1);

  const prevMimic = mimic.id;
  ({ mimic, others } = await dealRound(ps));
  assert.notEqual(mimic.id, prevMimic, 'no mimic twice in a row');
  ps[0].s.emit('startVoting');
  await until(() => ps.every((p) => p.state.phase === 'voting'));
  // everyone piles on an innocent player
  const innocent = others[0];
  others[1].s.emit('vote', { targetId: innocent.id });
  mimic.s.emit('vote', { targetId: innocent.id });
  innocent.s.emit('vote', { targetId: others[1].id });
  await until(() => ps.every((p) => p.state.phase === 'results'));
  assert.equal(ps[0].state.round.outcome, 'wrong-accused');
  ps.forEach((p) => p.s.close());
});

test('reconnecting phone keeps its seat and its card', async () => {
  const ps = await party(['Ann', 'Ben', 'Cat']);
  await dealRound(ps);
  const ben = ps[1];
  const before = ben.state.round;
  const code = ben.state.code;
  ben.s.close();
  await until(() => !ps[0].state.players.find((x) => x.id === ben.id).connected);
  const again = phone('Ben');
  again.id = ben.id;
  again.s.emit('join', { code, playerId: ben.id });
  await until(() => again.state && again.state.round);
  assert.equal(again.state.round.isMimic, before.isMimic);
  assert.equal(again.state.round.secret, before.secret);
  assert.equal(again.state.players.length, 3);
  [ps[0], ps[2], again].forEach((p) => p.s.close());
});

test('needs 3 players and only the host can start', async () => {
  const ps = await party(['Ann', 'Ben']);
  ps[0].s.emit('start');
  await until(() => ps[0].toasts.length);
  assert.match(ps[0].toasts[0], /at least 3/);
  const cat = phone('Cat');
  cat.s.emit('join', { code: ps[0].state.code, name: 'Cat', playerId: cat.id });
  await until(() => cat.state);
  cat.s.emit('start');
  await until(() => cat.toasts.length);
  assert.match(cat.toasts[0], /Only the host/);
  [...ps, cat].forEach((p) => p.s.close());
});

test('random mode: new topic every round, no repeats until a pack runs out; mimic never twice in a row', async () => {
  const { PACKS } = require('../words');
  const ps = await party(['Ann', 'Ben', 'Cat']);
  // Places pack has 5 topics: 5 rounds must cover all 5, the 6th must differ from the 5th
  ps[0].s.emit('settings', { topic: 'Random:Places' });
  await until(() => ps[0].state.settings.topic === 'Random:Places');
  const seen = [];
  let lastMimic = null;
  for (let i = 0; i < 6; i++) {
    const { mimic } = await dealRound(ps);
    seen.push(ps[0].state.round.topic);
    assert.notEqual(mimic.id, lastMimic, 'mimic repeated');
    lastMimic = mimic.id;
    ps[0].s.emit('toLobby');
    await until(() => ps[0].state.phase === 'lobby');
  }
  const places = Object.keys(PACKS.Places);
  assert.deepEqual([...seen.slice(0, 5)].sort(), [...places].sort());
  assert.ok(seen.every((t) => places.includes(t)));
  assert.notEqual(seen[5], seen[4]);
  // a bogus setting is ignored
  ps[0].s.emit('settings', { topic: 'Random:Nope' });
  ps[0].s.emit('settings', { topic: 'Movies' });
  await until(() => ps[0].state.settings.topic === 'Movies');
  ps.forEach((p) => p.s.close());
});

test('spicy switch: off keeps Spicy topics out of Random, on lets them in', async () => {
  const { PACKS, TOPICS } = require('../words');
  const spicy = Object.keys(PACKS.Spicy);
  const ps = await party(['Ann', 'Ben', 'Cat']);
  assert.equal(ps[0].state.settings.spicy, true, 'spicy is on by default');
  ps[0].s.emit('settings', { spicy: false });
  await until(() => ps[0].state.settings.spicy === false);
  const total = Object.keys(TOPICS).length - spicy.length;
  const seen = new Set();
  for (let i = 0; i < total; i++) {
    await dealRound(ps);
    seen.add(ps[0].state.round.topic);
    ps[0].s.emit('toLobby');
    await until(() => ps[0].state.phase === 'lobby');
  }
  assert.equal(seen.size, total, 'every non-spicy topic played once');
  assert.ok(![...seen].some((t) => spicy.includes(t)), 'no spicy topic while switched off');
  ps.forEach((p) => p.s.close());
});
