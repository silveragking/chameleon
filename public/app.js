/* global io */
(() => {
  const socket = io();
  const $app = document.getElementById('app');
  const $toast = document.getElementById('toast');

  const store = {
    get id() {
      let id = localStorage.getItem('bi.playerId');
      if (!id) {
        id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());
        localStorage.setItem('bi.playerId', id);
      }
      return id;
    },
    get name() { return localStorage.getItem('bi.name') || ''; },
    set name(v) { localStorage.setItem('bi.name', v); },
    get code() { return localStorage.getItem('bi.code') || ''; },
    set code(v) { v ? localStorage.setItem('bi.code', v) : localStorage.removeItem('bi.code'); },
  };

  let state = null;
  let cardHidden = false;
  let lastPhaseKey = '';
  let countdownTimer = null;
  let lastHtml = '';
  let wakeLock = null;

  const urlCode = new URLSearchParams(location.search).get('code');

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const player = (id) => state.players.find((p) => p.id === id);
  const nameOf = (id) => (player(id) ? player(id).name : 'Someone');

  function toast(msg) {
    $toast.textContent = msg;
    $toast.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => $toast.classList.remove('show'), 2600);
  }

  async function keepAwake() {
    try {
      if ('wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch { /* not supported or denied */ }
  }

  // ---------- socket ----------
  socket.on('connect', () => {
    const code = store.code;
    if (code) socket.emit('join', { code, name: store.name, playerId: store.id });
    else render();
  });
  socket.on('disconnect', () => toast('Reconnecting…'));
  socket.on('joined', ({ code }) => {
    store.code = code;
    if (urlCode) history.replaceState(null, '', '/');
    keepAwake();
  });
  socket.on('toast', (msg) => {
    toast(msg);
    if (/No game with code/.test(msg) && store.code) { store.code = ''; state = null; render(); }
  });
  socket.on('kicked', () => {
    store.code = '';
    state = null;
    toast('You were removed from the game');
    render();
  });
  socket.on('state', (s) => {
    const key = `${s.roundNo}:${s.phase}`;
    if (key !== lastPhaseKey) {
      if (s.phase === 'clues') {
        cardHidden = false;
        if (navigator.vibrate) navigator.vibrate(s.round && s.round.isMimic ? [80, 60, 80, 60, 200] : 120);
      }
      lastPhaseKey = key;
    }
    state = s;
    if (s.phase === 'countdown') startCountdown(s.countdownMs);
    render();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state) keepAwake();
  });

  // ---------- countdown ----------
  function startCountdown(ms) {
    const endAt = Date.now() + ms;
    clearInterval(countdownTimer);
    const tick = () => {
      const el = document.getElementById('count');
      const left = endAt - Date.now();
      if (!el || !state || state.phase !== 'countdown') return clearInterval(countdownTimer);
      const n = Math.ceil((left - 500) / 1000);
      const txt = n > 0 ? String(n) : 'Look!';
      if (el.textContent !== txt) {
        el.textContent = txt;
        el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
      }
    };
    setTimeout(tick, 0);
    countdownTimer = setInterval(tick, 100);
  }

  // ---------- views ----------
  function homeView() {
    const code = urlCode || '';
    return `
      <section class="screen home">
        <div class="logo">${lizard()}<h1>Blend In</h1><p class="tag">One of you is just copying.</p></div>
        <label class="field">Your name
          <input id="name" maxlength="16" autocomplete="nickname" value="${esc(store.name)}" placeholder="e.g. Sam" />
        </label>
        <div class="join-row">
          <input id="code" maxlength="4" autocapitalize="characters" autocomplete="off" placeholder="CODE" value="${esc(code)}" />
          <button class="btn" data-act="join">Join</button>
        </div>
        <div class="or"><span>or</span></div>
        <button class="btn primary big" data-act="create">Start a new party</button>
        <details class="how">
          <summary>How to play</summary>
          <ol>
            <li>Everyone joins the same party on their phone.</li>
            <li>The host hits start. After a 3‑2‑1 countdown, each phone shows a topic and a <b>secret word</b>.</li>
            <li>One player secretly gets the <b>Mimic</b> screen instead. They don't know the word.</li>
            <li>Go around in the order shown. Each person says <b>one word</b> out loud that hints they know the secret, without giving it away.</li>
            <li>Vote on your phones for who you think the Mimic is.</li>
            <li>If the Mimic is caught, they get one guess at the secret word to steal the win.</li>
          </ol>
          <p class="muted">Scoring: Mimic escapes = +2 for the Mimic. Mimic caught but guesses the word = +1 for the Mimic. Mimic caught and misses = +2 for everyone else.</p>
        </details>
      </section>`;
  }

  function header() {
    return `<header class="bar">
      <span class="room">Party <b>${esc(state.code)}</b></span>
      ${state.roundNo ? `<span class="muted">Round ${state.roundNo}</span>` : ''}
      <button class="link" data-act="leave">Leave</button>
    </header>`;
  }

  function playersList({ showScores = true, kick = false } = {}) {
    return `<ul class="players">${state.players.map((p) => `
      <li class="${p.connected ? '' : 'off'}">
        <span class="avatar" style="--h:${hue(p.name)}">${esc(p.name[0] || '?').toUpperCase()}</span>
        <span class="pname">${esc(p.name)}${p.id === state.me ? ' <em>(you)</em>' : ''}${p.id === state.hostId ? ' <span title="Host">👑</span>' : ''}${p.connected ? '' : ' <em>offline</em>'}</span>
        ${showScores ? `<span class="score">${p.score}</span>` : ''}
        ${kick && state.isHost && p.id !== state.me ? `<button class="x" data-act="kick" data-id="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">✕</button>` : ''}
      </li>`).join('')}</ul>`;
  }

  function lobbyView() {
    const online = state.players.filter((p) => p.connected).length;
    const enough = online >= state.minPlayers;
    const link = `${location.origin}/?code=${state.code}`;
    return `${header()}
      <section class="screen">
        <div class="code-card">
          <span class="muted">Party code</span>
          <div class="big-code">${esc(state.code)}</div>
          <button class="btn small" data-act="share" data-link="${esc(link)}">Invite friends</button>
        </div>
        <h2>Players <span class="muted">(${online})</span></h2>
        ${playersList({ kick: true })}
        ${state.isHost ? hostSettings() + `
          <button class="btn primary big" data-act="start" ${enough ? '' : 'disabled'}>
            ${enough ? 'Start round' : `Waiting for ${state.minPlayers - online} more…`}</button>
          ${state.players.some((p) => p.score) ? '<button class="link center" data-act="resetScores">Reset scores</button>' : ''}`
        : `<p class="waiting">Waiting for ${esc(nameOf(state.hostId))} to start…</p>`}
      </section>`;
  }

  function topicOptions(current) {
    const opt = (value, label) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`;
    const packs = Object.entries(state.packs);
    return opt('Random', '🎲 Random: everything')
      + `<optgroup label="Random from one pack">${packs.map(([p]) => opt(`Random:${p}`, `🎲 ${p}`)).join('')}</optgroup>`
      + packs.map(([p, topics]) => `<optgroup label="${esc(p)}">${topics.map((t) => opt(t, t)).join('')}</optgroup>`).join('');
  }

  function hostSettings() {
    const s = state.settings;
    return `<div class="settings">
      <label class="field">Topic
        <select id="topic">${topicOptions(s.topic)}</select>
      </label>
      <p class="hint">${s.topic.startsWith('Random') ? '🎲 New random topic and new Mimic every round.' : '🎲 New Mimic every round. Topic stays the same.'}</p>
      ${s.topic === 'Random' ? `<label class="check"><input type="checkbox" id="spicy" ${s.spicy ? 'checked' : ''}/>
        <span>Include 🌶️ Spicy topics <span class="muted">(politics, culture war, hot takes)</span></span></label>` : ''}
      <label class="check"><input type="checkbox" id="mimicSeesTopic" ${s.mimicSeesTopic ? 'checked' : ''}/>
        <span>Mimic gets to see the topic <span class="muted">(easier for the Mimic)</span></span></label>
    </div>`;
  }

  function countdownView() {
    return `<section class="screen countdown">
      <p class="muted">Get ready… keep your screen to yourself</p>
      <div id="count" class="count pop">3</div>
    </section>`;
  }

  function wordGrid(words, secret, { pick = false } = {}) {
    if (!words) return '';
    return `<div class="grid">${words.map((w) => pick
      ? `<button class="cell pick" data-act="guess" data-word="${esc(w)}">${esc(w)}</button>`
      : `<div class="cell ${w === secret ? 'hit' : ''}">${esc(w)}</div>`).join('')}</div>`;
  }

  function secretCard() {
    const r = state.round;
    if (cardHidden) {
      return `<button class="card hidden-card" data-act="toggleCard">
        <span>👀</span><b>Tap to show your card</b></button>`;
    }
    if (r.isMimic) {
      return `<div class="card mimic" data-act="toggleCard">
        <div class="role">${lizard()}<div><small>You are the</small><strong>MIMIC</strong></div></div>
        <p>You don't know the secret word. Listen to the others and <b>blend in</b>.</p>
        ${r.topic ? `<div class="topic">Topic: <b>${esc(r.topic)}</b></div>${wordGrid(r.words, null)}`
          : '<div class="topic">You don\'t even get the topic. Good luck!</div>'}
        <small class="muted">Tap to hide</small>
      </div>`;
    }
    return `<div class="card real" data-act="toggleCard">
      <div class="topic">Topic: <b>${esc(r.topic)}</b></div>
      <small>The secret word is</small>
      <div class="secret">${esc(r.secret)}</div>
      ${wordGrid(r.words, r.secret)}
      <small class="muted">Tap to hide</small>
    </div>`;
  }

  function orderList() {
    const r = state.round;
    return `<ol class="order">${r.order.map((id, i) => `<li class="${i === 0 ? 'first' : ''}">
      ${esc(nameOf(id))}${id === state.me ? ' <em>(you)</em>' : ''}${i === 0 ? ' <span class="pill">starts</span>' : ''}</li>`).join('')}</ol>`;
  }

  function spectatorView() {
    return `${header()}<section class="screen">
      <div class="card hidden-card"><span>⏳</span><b>A round is in progress</b>
      <p class="muted">You'll be dealt in next round.</p></div>
      ${playersList()}</section>`;
  }

  function cluesView() {
    const r = state.round;
    if (!r.playing) return spectatorView();
    return `${header()}<section class="screen">
      ${secretCard()}
      <h2>Say one word, in this order</h2>
      ${orderList()}
      ${state.isHost
        ? '<button class="btn primary big" data-act="startVoting">Everyone\'s said their word → Vote</button>'
        : `<p class="waiting">When everyone has spoken, ${esc(nameOf(state.hostId))} will open voting.</p>`}
    </section>`;
  }

  function votingView() {
    const r = state.round;
    if (!r.playing) return spectatorView();
    const candidates = state.players.filter((p) => p.inRound);
    return `${header()}<section class="screen">
      <h2>Who's the Mimic?</h2>
      <p class="muted">${r.votesIn} of ${r.votersNeeded} votes in. You can change your vote until everyone's in.</p>
      <div class="vote-list">${candidates.map((p) => `
        <button class="vote ${r.myVote === p.id ? 'chosen' : ''}" data-act="vote" data-id="${esc(p.id)}" ${p.id === state.me ? 'disabled' : ''}>
          <span class="avatar" style="--h:${hue(p.name)}">${esc(p.name[0]).toUpperCase()}</span>
          <span class="pname">${esc(p.name)}${p.id === state.me ? ' <em>(you)</em>' : ''}</span>
          <span class="tick">${p.voted ? '✓ voted' : ''}</span>
        </button>`).join('')}</div>
      <button class="link center" data-act="toggleCard">${cardHidden ? 'Peek at my card' : 'Hide my card'}</button>
      ${cardHidden ? '' : secretCard()}
      ${state.isHost ? '<button class="btn big" data-act="forceTally">Reveal votes now</button>' : ''}
    </section>`;
  }

  function tallyList() {
    const r = state.round;
    const entries = Object.entries(r.tally || {}).sort((a, b) => b[1] - a[1]);
    return `<ul class="tally">${entries.map(([id, n]) => {
      const voters = Object.entries(r.votes).filter(([, t]) => t === id).map(([v]) => nameOf(v));
      return `<li><b>${esc(nameOf(id))}</b> <span class="pill">${n} vote${n === 1 ? '' : 's'}</span>
        <small class="muted">${esc(voters.join(', '))}</small></li>`;
    }).join('')}</ul>`;
  }

  function guessingView() {
    const r = state.round;
    if (r.isMimic) {
      return `${header()}<section class="screen">
        <div class="banner bad">You got caught!</div>
        <p>Steal the win: which one is the secret word?</p>
        <div class="topic">Topic: <b>${esc(r.topic)}</b></div>
        ${wordGrid(r.words, null, { pick: true })}
      </section>`;
    }
    return `${header()}<section class="screen">
      <div class="banner good">${esc(nameOf(r.mimicId))} was the Mimic!</div>
      <p class="waiting">They're guessing the secret word… 🤞</p>
      ${tallyList()}
    </section>`;
  }

  function resultsView() {
    const r = state.round;
    const mimic = esc(nameOf(r.mimicId));
    const mimicIsMe = r.mimicId === state.me;
    const messages = {
      caught: [`Caught! ${mimic} guessed “${esc(r.guess)}” and missed.`, mimicIsMe ? 'bad' : 'good'],
      'escaped-guess': [`${mimic} was caught but guessed the word!`, mimicIsMe ? 'good' : 'bad'],
      'wrong-accused': [`Wrong person! ${mimic} was the Mimic and got away.`, mimicIsMe ? 'good' : 'bad'],
      tie: [`It's a tie, so ${mimic} slipped away!`, mimicIsMe ? 'good' : 'bad'],
    };
    const [msg, tone] = messages[r.outcome] || ['Round over', ''];
    const pts = Object.entries(r.points || {}).map(([id, n]) => `${esc(nameOf(id))} +${n}`).join(' · ');
    return `${header()}<section class="screen">
      <div class="banner ${tone}">${msg}</div>
      <div class="reveal">
        <div><small class="muted">Mimic</small><b>${mimic}</b></div>
        <div><small class="muted">Secret word</small><b>${esc(r.secret)}</b></div>
        <div><small class="muted">Topic</small><b>${esc(r.topic)}</b></div>
      </div>
      ${r.tally && Object.keys(r.tally).length ? `<h2>Votes</h2>${tallyList()}` : ''}
      ${pts ? `<p class="points">${pts}</p>` : ''}
      <h2>Scores</h2>
      ${playersList({ kick: true })}
      ${state.isHost ? `${hostSettings()}
        <button class="btn primary big" data-act="start">Next round</button>
        <button class="link center" data-act="toLobby">Back to lobby</button>`
        : `<p class="waiting">Waiting for ${esc(nameOf(state.hostId))} to start the next round…</p>`}
    </section>`;
  }

  function render() {
    let html;
    if (!state || !store.code) html = homeView();
    else {
      html = {
        lobby: lobbyView, countdown: countdownView, clues: cluesView,
        voting: votingView, guessing: guessingView, results: resultsView,
      }[state.phase]();
    }
    if (html === lastHtml) return;
    // keep typed text across re-renders
    const saved = {};
    $app.querySelectorAll('input[id]').forEach((i) => { if (i.type !== 'checkbox') saved[i.id] = i.value; });
    const focused = document.activeElement && document.activeElement.id;
    $app.innerHTML = html;
    lastHtml = html;
    for (const [id, v] of Object.entries(saved)) {
      const el = document.getElementById(id);
      if (el) el.value = v;
    }
    if (focused && document.getElementById(focused)) document.getElementById(focused).focus();
  }

  // ---------- actions ----------
  $app.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const act = el.dataset.act;
    const nameInput = document.getElementById('name');
    const getName = () => {
      const n = (nameInput && nameInput.value.trim()) || '';
      if (!n) { toast('Enter your name first'); nameInput && nameInput.focus(); return null; }
      store.name = n;
      return n;
    };
    switch (act) {
      case 'create': {
        const name = getName();
        if (name) socket.emit('create', { name, playerId: store.id });
        break;
      }
      case 'join': {
        const name = getName();
        const code = document.getElementById('code').value.trim().toUpperCase();
        if (!name) break;
        if (code.length !== 4) { toast('Enter the 4-letter party code'); break; }
        socket.emit('join', { code, name, playerId: store.id });
        break;
      }
      case 'share': {
        const link = el.dataset.link;
        if (navigator.share) navigator.share({ title: 'Join my Blend In party', text: `Party code ${state.code}`, url: link }).catch(() => {});
        else if (navigator.clipboard) navigator.clipboard.writeText(link).then(() => toast('Invite link copied'));
        else toast(link);
        break;
      }
      case 'leave':
        if (!confirm('Leave this party?')) break;
        socket.emit('leave');
        store.code = '';
        state = null;
        render();
        break;
      case 'kick':
        if (confirm(`Remove ${nameOf(el.dataset.id)} from the party?`)) socket.emit('kick', { targetId: el.dataset.id });
        break;
      case 'toggleCard':
        cardHidden = !cardHidden;
        render();
        break;
      case 'vote':
        socket.emit('vote', { targetId: el.dataset.id });
        break;
      case 'guess':
        if (confirm(`Lock in “${el.dataset.word}”?`)) socket.emit('guess', { word: el.dataset.word });
        break;
      default:
        socket.emit(act); // start, startVoting, forceTally, toLobby, resetScores
    }
  });

  $app.addEventListener('change', (e) => {
    if (e.target.id === 'topic') socket.emit('settings', { topic: e.target.value });
    if (e.target.id === 'spicy') socket.emit('settings', { spicy: e.target.checked });
    if (e.target.id === 'mimicSeesTopic') socket.emit('settings', { mimicSeesTopic: e.target.checked });
  });

  $app.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (e.target.id === 'code') $app.querySelector('[data-act="join"]').click();
  });
  $app.addEventListener('input', (e) => {
    if (e.target.id === 'code') e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '');
  });

  // ---------- bits ----------
  function hue(s) {
    let h = 0;
    for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  }
  function lizard() {
    return `<svg class="lizard" viewBox="0 0 64 64" aria-hidden="true"><path fill="currentColor" d="M50 14c-6-4-15-3-20 2-4 4-5 9-3 13 2 3 6 4 9 2 2-2 2-5 0-6-1-1-3 0-3 1-2-2 0-6 3-7 5-2 10 1 11 6 1 6-3 12-10 14-9 3-19-1-24-9-2-4-7-4-8 0 0 4 3 7 6 9 3 2 3 5 0 6l-4 2 4 1 6-2 4 3-1 4 3 0 2-5c6 1 12 0 17-3l3 4 3-1-2-5c5-4 8-10 8-16 0-7-3-12-8-15zm-1 4a2 2 0 110 4 2 2 0 010-4z"/></svg>`;
  }

  render();
})();
