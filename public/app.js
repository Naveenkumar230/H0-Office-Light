'use strict';

const FLOORS = [
  ['ground_floor', 'Ground floor', 2],
  ['first_floor',  'First floor', 6],
  ['second_floor', 'Second floor', 14],
  ['third_floor',  'Third floor', 13],
  ['fourth_floor', 'Fourth floor', 1],
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DEFAULT_SCHED = { enabled: false, on: '09:00', off: '18:00', lunch: { enabled: true, start: '13:00', end: '14:00' }, days: [1, 2, 3, 4, 5, 6] };

// id, label, page background, accent (used for the swatch in the theme menu)
const THEMES = [
  ['corporate', 'Corporate Blue',   '#f3f5f9', '#2563eb'],
  ['graphite',  'Graphite Dark',    '#16181d', '#3b82f6'],
  ['sage',      'Sage Calm',        '#eef3ee', '#2f8f5b'],
  ['amethyst',  'Royal Amethyst',   '#1a1030', '#a78bfa'],
  ['burgundy',  'Burgundy Classic', '#faf5f2', '#8c1d3f'],
  ['peacock',   'Peacock Teal',     '#06292c', '#2dd4bf'],
  ['platinum',  'Platinum Silver',  '#eceef2', '#374151'],
  ['blush',     'Blush Pink',       '#fdf1f6', '#e8478b'],
];
// Per-floor colors (must match [data-accent] rules in style.css)
const ACCENTS = [
  ['blue',   'Blue',   '#2563eb'],
  ['amber',  'Amber',  '#d98a1f'],
  ['green',  'Green',  '#2f8f5b'],
  ['gold',   'Gold',   '#f0b429'],
  ['violet', 'Violet', '#7c5cff'],
];

const devices = new Map();   // "floor/n" -> device
let schedules = {};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const floorOf = (id) => FLOORS.find((f) => f[0] === id);

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};

// ── Login (one login for the whole dashboard + Settings) ─────
const AUTH = { email: 'ho@ctlindia.com', pass: 'ho@ctl' };
const Auth = {
  ok() { try { return sessionStorage.getItem('auth') === '1' || localStorage.getItem('auth') === '1'; } catch { return false; } },
  login(email, pass, keep) {
    if (email.trim().toLowerCase() !== AUTH.email || pass !== AUTH.pass) return false;
    try { (keep ? localStorage : sessionStorage).setItem('auth', '1'); } catch { /* ignore */ }
    return true;
  },
  logout() { try { sessionStorage.removeItem('auth'); localStorage.removeItem('auth'); } catch { /* ignore */ } },
  
};


// ── Settings lock: asks for this password every time Settings is opened ──
const SETTINGS_PASS = 'ho@ctl';   // change this to your own
let settingsOk = false;                 // memory only: reset on refresh and when leaving Settings

// ── Light names (room names) ─────────────────────────────────
// The server (and its database) is the source of truth. localStorage is only a cache
// so names show instantly on first paint before the WebSocket snapshot arrives.
let names = store.get('lightNames', {});
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nameOf = (floor, n) => names[`${floor}/${n}`] || `Light ${n}`;

// Gear icon in the top bar (only visible after login)
function paintAuth() {
  let b = $('#settingsBtn');
  if (!b) {
    b = document.createElement('a');
    b.id = 'settingsBtn'; b.className = 'icon'; b.href = '#settings';
    b.title = 'Settings'; b.setAttribute('aria-label', 'Settings'); b.textContent = '⚙️';
    ($('.barR') || $('.bar') || document.body).prepend(b);
  }
  b.hidden = !Auth.ok();
}

// ── Sound (synthesized, no audio files needed) ───────────────
const Sound = (() => {
  let ctx = null, master = null;
  let muted = store.get('muted', false) === true;

  const init = () => {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.45;
      const comp = ctx.createDynamicsCompressor();
      master.connect(comp); comp.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  // Dry noise burst with a built-in fast decay (gives crisp, clicky transients)
  const burst = (c, t, { f = 3000, q = 1, type = 'bandpass', tau = 0.006, gain = 1, dur = 0.05 }) => {
    const len = Math.ceil(c.sampleRate * dur);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (c.sampleRate * tau));
    const s = c.createBufferSource(); s.buffer = buf;
    const flt = c.createBiquadFilter(); flt.type = type; flt.frequency.value = f; flt.Q.value = q;
    const g = c.createGain(); g.gain.value = gain;
    s.connect(flt); flt.connect(g); g.connect(master); s.start(t);
  };
  // Short damped ring of the plastic body / housing
  const ring = (c, t, f, gain, decay) => {
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + decay + 0.01);
  };

  // One mechanical toggle / rocker switch:
  //   "click" = the contact snaps over (sharp, high), then "clack" = the lever hits its stop (low, woody).
  // OFF is a touch lower and quicker than ON, like a real switch.
  function mech(c, t, v, on, p = 1) {
    const k = (on ? 1 : 0.82) * p;
    const gap = on ? 0.024 : 0.019;
    burst(c, t, { f: 3600 * k, q: 1.2, tau: 0.004, gain: 1.6 * v, dur: 0.03 });
    ring(c, t, 2300 * k, 0.16 * v, 0.03);
    ring(c, t, 4100 * k, 0.09 * v, 0.02);
    const t2 = t + gap;
    burst(c, t2, { f: 1400 * k, q: 0.9, tau: 0.007, gain: 1.3 * v, dur: 0.05 });
    burst(c, t2, { f: 600, type: 'lowpass', q: 0.7, tau: 0.012, gain: 1.4 * v, dur: 0.08 });
    ring(c, t2, 190 * k, 0.45 * v, 0.07);
    ring(c, t2, 720 * k, 0.12 * v, 0.045);
  }

  // One single switch / button-press sound for every action (relay, light, floor, building).
  // The 2nd argument is ignored on purpose: no repeated clicks.
  function play(on) {
    if (muted) return;
    const c = init(); if (!c) return;
    mech(c, c.currentTime + 0.01, 0.55, on, 1 + (Math.random() - 0.5) * 0.04);
    if (navigator.vibrate) navigator.vibrate(8);
  }
  function tick() {
    if (muted) return;
    const c = init(); if (!c) return;
    mech(c, c.currentTime + 0.01, 0.35, true, 1.15);
  }
  return {
    play, tick,
    get muted() { return muted; },
    setMuted(v) { muted = v; store.set('muted', v); },
  };
})();

// ── Theme + per-floor colors ─────────────────────────────────
const root = document.documentElement;
let theme = store.get('theme', 'corporate');
if (!THEMES.some((t) => t[0] === theme)) theme = 'corporate';
const floorAccent = store.get('floorAccent', {});
const accentOf = (id) => (ACCENTS.some((a) => a[0] === floorAccent[id]) ? floorAccent[id] : '');
const accentAttr = (id) => (accentOf(id) ? `data-accent="${accentOf(id)}"` : '');

function applyTheme() {
  root.dataset.theme = theme;
  const meta = $('meta[name="theme-color"]');
  const t = THEMES.find((x) => x[0] === theme);
  if (meta && t) meta.content = t[2];
  $('#themeMenu').innerHTML = THEMES.map(([id, name, bg, acc]) => `
    <button type="button" class="tm" role="menuitemradio" data-theme-pick="${id}" aria-checked="${id === theme}">
      <i class="chip" style="--c1:${bg};--c2:${acc}"></i><span>${name}</span><b class="tick">✓</b>
    </button>`).join('');
}
function setMenu(open) {
  $('#themeMenu').hidden = !open;
  $('#theme').setAttribute('aria-expanded', String(open));
}
$('#theme').onclick = (e) => { e.stopPropagation(); setMenu($('#themeMenu').hidden); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
document.addEventListener('click', (e) => {
  const pick = e.target.closest('[data-theme-pick]');
  if (pick) {
    theme = pick.dataset.themePick;
    store.set('theme', theme);
    applyTheme();
    setMenu(false);
    Sound.tick();
  } else if (!e.target.closest('.menuWrap')) setMenu(false);
});
applyTheme();

function paintSound() {
  const b = $('#sound');
  b.textContent = Sound.muted ? '🔇' : '🔊';
  b.setAttribute('aria-pressed', String(!Sound.muted));
  b.title = Sound.muted ? 'Sound off' : 'Sound on';
}
$('#sound').onclick = () => {
  Sound.setMuted(!Sound.muted);
  paintSound();
  if (!Sound.muted) Sound.play(true, 1);
};
paintSound();

// ── Helpers ──────────────────────────────────────────────────
function stats(scope) {
  let on = 0, total = 0;
  FLOORS.forEach(([id, , count]) => {
    if (scope !== 'all' && scope !== id) return;
    total += count * 3;
    devices.forEach((d) => { if (d.floor === id) on += d.channels.filter((c) => c.state === true).length; });
  });
  return { on, total };
}

const lampSVG = (id, cls, attrs) => `
  <svg class="lampsvg ${cls}" ${attrs || `data-scope="${id}"`} viewBox="0 0 200 220" aria-hidden="true">
    <defs>
      <linearGradient id="c-${id}" x1="0" y1="0" x2="0" y2="1"><stop class="s1" offset="0"/><stop class="s2" offset="1"/></linearGradient>
      <linearGradient id="d-${id}" x1="0" y1="0" x2="0" y2="1"><stop class="d1" offset="0"/><stop class="d2" offset="1"/></linearGradient>
    </defs>
    <path class="cone" d="M72 98 L8 218 H192 L128 98Z" fill="url(#c-${id})"/>
    <line class="cord" x1="100" y1="0" x2="100" y2="54"/>
    <path d="M60 94 A40 40 0 0 1 140 94Z" fill="url(#d-${id})"/>
    <ellipse class="bulb" cx="100" cy="98" rx="14" ry="5"/>
  </svg>`;

// ── 12-hour time helpers (stored as 24h "HH:MM" on the server, shown as 12h with AM/PM) ──
const pad2 = (n) => String(n).padStart(2, '0');
function to12(hm) {
  const [h, m] = hm.split(':').map(Number);
  return { h: h % 12 || 12, m, p: h >= 12 ? 'PM' : 'AM' };
}
const fmt12 = (hm) => { const t = to12(hm); return `${t.h}:${pad2(t.m)} ${t.p}`; };

function timeField(f, label, hm) {
  const t = to12(hm);
  const hours = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}" ${t.h === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('');
  const mins = Array.from({ length: 60 }, (_, i) => `<option value="${i}" ${t.m === i ? 'selected' : ''}>${pad2(i)}</option>`).join('');
  return `
    <div class="tf" data-f="${f}" role="group" aria-label="${label}">
      <span class="tfl">${label}</span>
      <div class="tsel">
        <select data-part="h" aria-label="${label} hour">${hours}</select>
        <b>:</b>
        <select data-part="m" aria-label="${label} minute">${mins}</select>
        <select data-part="p" aria-label="${label} AM or PM">
          <option ${t.p === 'AM' ? 'selected' : ''}>AM</option><option ${t.p === 'PM' ? 'selected' : ''}>PM</option>
        </select>
      </div>
    </div>`;
}
function getTime(card, f) {
  const w = $(`.tf[data-f="${f}"]`, card);
  const h = +$('[data-part="h"]', w).value, m = +$('[data-part="m"]', w).value, p = $('[data-part="p"]', w).value;
  return `${pad2((h % 12) + (p === 'PM' ? 12 : 0))}:${pad2(m)}`;
}
function setTime(card, f, hm) {
  const w = $(`.tf[data-f="${f}"]`, card), t = to12(hm);
  $('[data-part="h"]', w).value = String(t.h);
  $('[data-part="m"]', w).value = String(t.m);
  $('[data-part="p"]', w).value = t.p;
}

// Building schedule ("all") applies to every floor, unless a floor turns on its own different time.
function sched(scope, title) {
  const isFloor = scope !== 'all';
  const s = schedules[scope] || DEFAULT_SCHED;
  const g = schedules.all || DEFAULT_SCHED;
  const label = isFloor ? (s.enabled ? 'Different time' : 'Building time') : (s.enabled ? 'Running' : 'Paused');
  const inherit = isFloor ? `
    <p class="inherit ${s.enabled ? 'hide' : ''}">Follows the building schedule: on at ${fmt12(g.on)}, off at ${fmt12(g.off)}${g.lunch.enabled ? `, lunch ${fmt12(g.lunch.start)} to ${fmt12(g.lunch.end)}` : ''}${g.enabled ? '' : ' (building schedule is paused)'}.</p>` : '';
  return `
  <section class="card sched" data-sched="${scope}">
    <header>
      <h2>${title}</h2>
      <label class="swl"><input type="checkbox" data-f="enabled" ${s.enabled ? 'checked' : ''}><span class="track"></span><span class="state">${label}</span></label>
    </header>
    ${inherit}
    <div class="custom ${isFloor && !s.enabled ? 'hide' : ''}">
      <div class="times">
        ${timeField('on', 'Lights on', s.on)}
        ${timeField('off', 'Lights off', s.off)}
      </div>
      <div class="lunch">
        <label class="swl"><input type="checkbox" data-f="lunch" ${s.lunch.enabled ? 'checked' : ''}><span class="track"></span>Switch off for lunch</label>
        <div class="times ${s.lunch.enabled ? '' : 'hide'}">
          ${timeField('ls', 'Lunch starts', s.lunch.start)}
          ${timeField('le', 'Lunch ends', s.lunch.end)}
        </div>
      </div>
      <div class="days" role="group" aria-label="Days this schedule runs">
        ${DAYS.map((d, i) => `<button type="button" data-day="${i}" aria-label="${d}" aria-pressed="${s.days.includes(i)}">${d[0]}</button>`).join('')}
      </div>
    </div>
    <div class="saveRow">
      <button type="button" class="btn on" data-save disabled>Save schedule</button>
      <span class="saveNote">All changes saved</span>
    </div>
  </section>`;
}

// ── Views ────────────────────────────────────────────────────
function homeView() {
  return `
  <div class="home">
    <div class="homeMain">
      <section class="hero">
        ${lampSVG('all', 'big')}
        <div class="heroText">
          <h1>Whole building</h1>
          <p class="count" data-scope="all"></p>
          <div class="row">
            <button class="btn on" data-act="all" data-state="1">Turn all on</button>
            <button class="btn" data-act="all" data-state="0">Turn all off</button>
          </div>
        </div>
      </section>

      <h2 class="sec">Floors</h2>
      <div class="floors">
        ${FLOORS.map(([id, name]) => `
          <article class="fcard" ${accentAttr(id)}>
            <h3><a class="stretch" href="#floor/${id}">${name}</a></h3>
            <p class="count" data-scope="${id}"></p>
            ${lampSVG(id, 'mini')}
            <span class="ctag" data-floor="${id}" hidden>Different time</span>
            <button class="sw" data-act="floor" data-floor="${id}" aria-pressed="false" aria-label="Turn ${name.toLowerCase()} on or off"></button>
          </article>`).join('')}
      </div>
    </div>
    <aside class="homeSide">
      ${sched('all', 'Building schedule')}
    </aside>
  </div>`;
}
function floorView(id) {
  const [, name, count] = floorOf(id);
  const acc = accentOf(id);
  return `
  <div class="floorPage" ${accentAttr(id)} data-floor-page="${id}">
    <a class="back" href="#">← All floors</a>
    <div class="floorLayout">
      <div class="floorMain">
        <section class="hero compact">
          ${lampSVG(id, 'big')}
          <div class="heroText">
            <h1>${name}</h1>
            <p class="count" data-scope="${id}"></p>
            <div class="row">
              <button class="btn on" data-act="floor" data-floor="${id}" data-state="1">Turn on</button>
              <button class="btn" data-act="floor" data-floor="${id}" data-state="0">Turn off</button>
            </div>
            <div class="palette" role="radiogroup" aria-label="${name} color">
              <span class="plabel">Color</span>
              <button type="button" class="dotbtn auto" role="radio" data-pick-accent="" aria-checked="${!acc}" aria-label="Follow theme" title="Follow theme"></button>
              ${ACCENTS.map(([k, n, c]) => `<button type="button" class="dotbtn" role="radio" data-pick-accent="${k}" aria-checked="${acc === k}" aria-label="${n}" title="${n}" style="--c:${c}"></button>`).join('')}
            </div>
          </div>
        </section>

        <h2 class="sec">Lights on this floor</h2>
        <div class="grid">
          ${Array.from({ length: count }, (_, i) => {
            const ln = esc(nameOf(id, i + 1));
            return `
            <article class="dev offline" data-floor="${id}" data-n="${i + 1}">
              <button class="sw dsw" data-act="device" aria-pressed="false" aria-label="Turn all lamps of ${ln} on or off"></button>
              ${lampSVG(`${id}-${i + 1}`, 'dlamp', `data-dev="${id}/${i + 1}"`)}
              <h3>${ln}</h3>
              <p class="meta">Offline</p>
              <ul class="rows">
                ${[1, 2, 3].map((r) => `
                  <li><span>L${r}</span>
                    <button class="sw rsw" data-act="relay" data-r="${r}" data-s="unk" aria-pressed="false" aria-label="${name}, ${ln}, lamp ${r}"></button>
                  </li>`).join('')}
              </ul>
            </article>`;
          }).join('')}
        </div>
      </div>

      <aside class="floorSide">
        ${sched(id, `${name} schedule`)}
      </aside>
    </div>
  </div>`;
}

function loginView() {
  return `
  <div class="loginWrap">
    <form class="loginCard" id="loginForm" method="post" action="#" autocomplete="on">
      <div class="mood" id="mood" data-mood="idle" data-lv="0" aria-live="polite">
        <span class="moodFace" id="moodFace">🙂</span>
        <span class="moodText" id="moodText">Enter your password</span>
      </div>
      <div>
        <h1>Sign in</h1>
        <p>Enter your login to open the light control.</p>
      </div>
      <label class="fld">Email
        <input class="txt" id="loginEmail" type="email" name="email" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="name@company.com" required>
      </label>
      <label class="fld">Password
        <span class="passRow">
          <input class="txt" id="loginPass" type="password" name="pass" autocomplete="current-password" placeholder="Password" required>
          <button type="button" class="eye" data-showpass>Show</button>
        </span>
      </label>
      <label class="swl"><input type="checkbox" name="keep"><span class="track"></span>Keep me signed in</label>
      <div class="loginErr" role="alert"></div>
      <button type="submit" class="btn on">Sign in</button>
    </form>
  </div>`;
}

function settingsLockView() {
  return `
  <div class="loginWrap">
    <form class="loginCard" id="settingsLockForm" autocomplete="off">
      <div>
        <h1>🔒 Settings</h1>
        <p>Enter the settings password to continue.</p>
      </div>
      <label class="fld">Settings password
        <span class="passRow">
          <input class="txt" id="settingsPass" type="password" autocomplete="new-password" placeholder="Password" required>
          <button type="button" class="eye" data-showpass>Show</button>
        </span>
      </label>
      <div class="loginErr" role="alert"></div>
      <button type="submit" class="btn on">Unlock</button>
      <a class="btn" href="#" style="text-align:center">Cancel</a>
    </form>
  </div>`;
}

function settingsView() {
  const total = FLOORS.reduce((a, f) => a + f[2], 0);
  const tags = ['G', '1', '2', '3', '4'];
  return `
  <div class="settingsPage">
    <a class="back" href="#">← All floors</a>

    <header class="setHero">
      <div class="setHeroIcon" aria-hidden="true">⚙️</div>
      <div class="setHeroText">
        <h1>Settings</h1>
        <p>Give every light a room name so your team can find it instantly.</p>
      </div>
      <div class="setStats">
        <div class="setStat"><b id="statNamed">0</b><span>Named</span></div>
        <div class="setStat"><b>${total}</b><span>Total lights</span></div>
        <div class="setStat"><b>${FLOORS.length}</b><span>Floors</span></div>
      </div>
    </header>

    <div class="setBar">
      <label class="setSearch">
        <span aria-hidden="true">🔍</span>
        <input type="search" id="nameSearch" placeholder="Search rooms or floors…" autocomplete="off" aria-label="Search lights">
      </label>
      <span class="setDirty" id="setDirty" hidden>Unsaved changes</span>
      <div class="setActions">
        <button type="button" class="sBtn primary" data-set-save disabled>💾 Save names</button>
        <button type="button" class="sBtn" data-set-reset>↺ Reset all</button>
        <button type="button" class="sBtn danger" data-logout>⎋ Log out</button>
      </div>
    </div>

    ${FLOORS.map(([id, name, count], fi) => `
      <section class="setFloor" ${accentAttr(id)} data-set-floor="${id}" style="--i:${fi}">
        <header class="sfHead">
          <span class="sfNum" aria-hidden="true">${tags[fi]}</span>
          <div class="sfTitle">
            <h2>${name}</h2>
            <p><span data-floor-named="${id}">0</span> of ${count} named</p>
          </div>
          <div class="sfBar" aria-hidden="true"><i data-floor-bar="${id}"></i></div>
        </header>
        <div class="nameGrid">
          ${Array.from({ length: count }, (_, i) => `
            <label class="nameField">
              <span class="nfTag">${i + 1}</span>
              <span class="nfBody">
                <span class="nfLabel">Light ${i + 1}</span>
                <input type="text" maxlength="28" data-name-key="${id}/${i + 1}" value="${esc(names[`${id}/${i + 1}`] || '')}" placeholder="e.g. Packing hall" autocomplete="off" aria-label="${name}, light ${i + 1} name">
              </span>
              <small class="nfCount">0/28</small>
            </label>`).join('')}
        </div>
      </section>`).join('')}

    <p class="setEmpty" id="setEmpty" hidden>No lights match your search.</p>
  </div>`;
}

// Refresh counters, progress bars and the unsaved-changes state
function paintSettings() {
  const page = $('.settingsPage');
  if (!page) return;
  let named = 0, dirty = false;
  FLOORS.forEach(([id, , count]) => {
    let n = 0;
    $$(`[data-name-key^="${id}/"]`, page).forEach((i) => {
      const v = i.value.trim();
      const f = i.closest('.nameField');
      f.classList.toggle('filled', !!v);
      $('.nfCount', f).textContent = `${i.value.length}/28`;
      if (v) n++;
      if (v !== (names[i.dataset.nameKey] || '')) dirty = true;
    });
    named += n;
    $(`[data-floor-named="${id}"]`, page).textContent = n;
    $(`[data-floor-bar="${id}"]`, page).style.width = `${(n / count) * 100}%`;
  });
  $('#statNamed', page).textContent = named;
  $('#setDirty', page).hidden = !dirty;
  $('[data-set-save]', page).disabled = !dirty;
}

// Search box: filters lights by name, number or floor
function filterNames(q) {
  q = q.trim().toLowerCase();
  let any = false;
  $$('.setFloor').forEach((sec) => {
    const floorName = floorOf(sec.dataset.setFloor)[1].toLowerCase();
    let shown = 0;
    $$('.nameField', sec).forEach((f) => {
      const hay = `${floorName} ${$('.nfLabel', f).textContent} ${$('input', f).value}`.toLowerCase();
      const hit = !q || hay.includes(q);
      f.hidden = !hit;
      if (hit) shown++;
    });
    sec.hidden = shown === 0;
    if (shown) any = true;
  });
  $('#setEmpty').hidden = any;
}

document.addEventListener('input', (e) => {
  if (e.target.id === 'nameSearch') return filterNames(e.target.value);
  if (e.target.dataset && e.target.dataset.nameKey) paintSettings();
});

function route() {
  paintAuth();
  if (!Auth.ok()) {
    $('#app').innerHTML = loginView();
    const em = $('#loginEmail'); if (em) em.focus();   // focus the email so the browser shows saved logins
    setTimeout(syncMood, 250); setTimeout(syncMood, 900); // catches autofill that fills in after load
    return;
  }

    const wantSettings = location.hash === '#settings';
  if (!wantSettings) settingsOk = false;          // leaving Settings locks it again
  if (wantSettings && !settingsOk) {
    $('#app').innerHTML = settingsLockView();
    const sp = $('#settingsPass'); if (sp) sp.focus();
    return;
  }

  const m = location.hash.match(/^#floor\/(\w+)$/);
  const id = m && floorOf(m[1]) ? m[1] : null;
  $('#app').innerHTML = location.hash === '#settings' ? settingsView() : id ? floorView(id) : homeView();
  window.scrollTo(0, 0);
    if (location.hash === '#settings') paintSettings();

  patch();
}

// ── Live updates ─────────────────────────────────────────────
// Replays the light-up flicker (or the quick dim) when a lamp's brightness changes
function fx(cls, ...els) {
  els.forEach((el) => {
    el.classList.remove('ignite', 'snuff');
    void el.getBoundingClientRect();
    el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), 900);
  });
}

function setLit(el, v, ...extra) {
  const prev = parseFloat(el.dataset.lit);
  el.style.setProperty('--lit', v.toFixed(2));
  el.dataset.lit = String(v);
  if (!Number.isNaN(prev) && prev !== v) fx(v > prev ? 'ignite' : 'snuff', el, ...extra);
}

// Update only the live parts (never touches schedule inputs)
function patch() {
  $$('.lampsvg:not([data-dev])').forEach((s) => {
    const t = stats(s.dataset.scope);
    setLit(s, t.total ? t.on / t.total : 0);
  });
  $$('.count').forEach((p) => {
    if (!p.dataset.scope) return;                     // the Settings subtitle has no scope
    const t = stats(p.dataset.scope);
    p.textContent = `${t.on} of ${t.total} lights on`;
  });
  $$('.sw[data-floor]:not(.rsw)').forEach((b) => b.setAttribute('aria-pressed', String(stats(b.dataset.floor).on > 0)));
  $$('.ctag').forEach((t) => { const s = schedules[t.dataset.floor]; t.hidden = !(s && s.enabled); });

  $$('.dev').forEach((el) => {
    const d = devices.get(`${el.dataset.floor}/${el.dataset.n}`);
    const on = d ? d.channels.filter((c) => c.state === true).length : 0;
    el.classList.toggle('offline', !d || !d.online);
    $('.meta', el).textContent = d && d.online ? `Online · ${d.rssi} dBm` : 'Offline · lights fall back to on';
    $('.dsw', el).setAttribute('aria-pressed', String(on > 0));
    setLit($('.dlamp', el), on / 3, el);
    if (!d) return;
    $$('.rsw', el).forEach((b, i) => {
      const s = d.channels[i].state;
      b.dataset.s = s === null ? 'unk' : s ? 'on' : 'off';
      b.setAttribute('aria-pressed', String(s === true));
      b.classList.remove('pending');
    });
  });
}

function refreshSched() {
  if (document.activeElement && document.activeElement.closest('.sched')) return;
  $$('.sched').forEach((c) => { if (c.dataset.dirty) return; c.outerHTML = sched(c.dataset.sched, $('h2', c).textContent); });
}

// ── Commands ─────────────────────────────────────────────────
let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `show${err ? ' err' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 2400);
}

async function api(url, method, body) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'Request failed');
  return j;
}

async function send(body, switches) {
  switches.forEach((l) => l.classList.add('pending'));
  setTimeout(() => switches.forEach((l) => l.classList.remove('pending')), 4000);
  try { await api('/api/command', 'POST', body); } catch (e) {
    switches.forEach((l) => l.classList.remove('pending'));
    toast(e.message, true);
  }
}

function collect(card) {
  const g = (f) => $(`[data-f="${f}"]`, card);
  return {
    enabled: g('enabled').checked, on: getTime(card, 'on'), off: getTime(card, 'off'),
    lunch: { enabled: g('lunch').checked, start: getTime(card, 'ls'), end: getTime(card, 'le') },
    days: $$('[data-day][aria-pressed="true"]', card).map((b) => +b.dataset.day),
  };
}

// When a floor switches to its own time, start from the building's times
function prefill(card) {
  const a = schedules.all || DEFAULT_SCHED;
  setTime(card, 'on', a.on); setTime(card, 'off', a.off);
  setTime(card, 'ls', a.lunch.start); setTime(card, 'le', a.lunch.end);
  $('[data-f="lunch"]', card).checked = a.lunch.enabled;
  $$('[data-day]', card).forEach((b) => b.setAttribute('aria-pressed', String(a.days.includes(+b.dataset.day))));
}

// Update the card's look only (nothing is saved here)
function syncUI(card) {
  const isFloor = card.dataset.sched !== 'all';
  const enabled = $('[data-f="enabled"]', card).checked;
  $('.state', card).textContent = isFloor ? (enabled ? 'Different time' : 'Building time') : (enabled ? 'Running' : 'Paused');
  $('.lunch .times', card).classList.toggle('hide', !$('[data-f="lunch"]', card).checked);
  if (isFloor) {
    $('.custom', card).classList.toggle('hide', !enabled);
    $('.inherit', card).classList.toggle('hide', enabled);
  }
}

function markDirty(card, dirty = true) {
  card.dataset.dirty = dirty ? '1' : '';
  $('[data-save]', card).disabled = !dirty;
  $('.saveNote', card).textContent = dirty ? 'You have unsaved changes' : 'All changes saved';
}

// Runs only when the Save button is pressed
async function saveSched(card) {
  const isFloor = card.dataset.sched !== 'all';
  const body = collect(card);
  if (!isFloor || body.enabled) {
    if (body.on >= body.off) return toast('Lights off must be later than lights on', true);
    if (body.lunch.enabled && body.lunch.start >= body.lunch.end) return toast('Lunch ends must be later than lunch starts', true);
  }
  const btn = $('[data-save]', card);
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    schedules[card.dataset.sched] = await api(`/api/schedules/${card.dataset.sched}`, 'PUT', body);
    markDirty(card, false);
    toast(isFloor && !body.enabled ? 'Floor follows the building schedule' : 'Schedule saved');
  } catch (e) { toast(e.message, true); btn.disabled = false; }
  btn.textContent = 'Save schedule';
}

document.addEventListener('change', (e) => {
  const c = e.target.closest('.sched');
  if (!c) return;
  if (e.target.dataset.f === 'enabled' && c.dataset.sched !== 'all' && e.target.checked) prefill(c);
  syncUI(c);
  markDirty(c);
});

document.addEventListener('click', (e) => {
  // Floor color picker
  const pa = e.target.closest('[data-pick-accent]');
  if (pa) {
    const page = pa.closest('.floorPage');
    const id = page.dataset.floorPage;
    const k = pa.dataset.pickAccent;
    if (k) floorAccent[id] = k; else delete floorAccent[id];
    store.set('floorAccent', floorAccent);
    if (k) page.dataset.accent = k; else delete page.dataset.accent;
    $$('[data-pick-accent]', page).forEach((x) => x.setAttribute('aria-checked', String(x === pa)));
    Sound.tick();
    return;
  }

  const sv = e.target.closest('[data-save]');
  if (sv) return saveSched(sv.closest('.sched'));

  const day = e.target.closest('[data-day]');
  if (day) {
    day.setAttribute('aria-pressed', String(day.getAttribute('aria-pressed') !== 'true'));
    return markDirty(day.closest('.sched'));
  }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const dev = b.closest('.dev');
  const floor = b.dataset.floor || b.closest('[data-floor]')?.dataset.floor;

  if (b.dataset.act === 'relay') {
    const state = b.dataset.s !== 'on';
    Sound.play(state, 1);
    send({ scope: 'relay', floor, light: +dev.dataset.n, relay: +b.dataset.r, state }, [b]);
  } else if (b.dataset.act === 'device') {
    const sw = $$('.rsw', dev);
    const state = !sw.some((l) => l.dataset.s === 'on');
    Sound.play(state, 2);
    send({ scope: 'device', floor, light: +dev.dataset.n, state }, sw);
  } else if (b.dataset.act === 'floor') {
    const state = b.dataset.state ? b.dataset.state === '1' : stats(floor).on === 0;
    Sound.play(state, 4);
    send({ scope: 'floor', floor, state }, $$('.rsw'));
  } else if (b.dataset.act === 'all') {
    const state = b.dataset.state === '1';
    Sound.play(state, 6);
    send({ scope: 'all', state }, $$('.rsw'));
  }
});

// ── Password mood: happier as more is correct, angrier as more is wrong ──
function moodFor(typed) {
  const real = AUTH.pass;
  if (!typed) return { m: 'idle', lv: 0, face: '🙂', text: 'Enter your password' };
  let k = 0;
  while (k < typed.length && k < real.length && typed[k] === real[k]) k++;
  const wrong = typed.length - k;
  if (wrong > 0) {
    const lv = Math.min(wrong, 4);
    return {
      m: 'angry', lv,
      face: ['🤦‍♀️', '😠', '😡', '👿'][lv - 1],
      text: ['Hmm, that is not right', 'Wrong, check again', 'Definitely wrong!', 'Nope. Not even close!'][lv - 1],
    };
  }
  if (k === real.length) return { m: 'happy', lv: 4, face: '😍', text: 'Perfect, that is it!' };
  const p = k / real.length;
  if (p < 0.5) return { m: 'happy', lv: 1, face: '😊', text: 'So far so good' };
  if (p < 0.8) return { m: 'happy', lv: 2, face: '😄', text: 'Looking good' };
  return { m: 'happy', lv: 3, face: '😁', text: 'Almost there' };
}

function syncMood() {
  const pass = $('#loginPass'), box = $('#mood'), face = $('#moodFace');
  if (!pass || !box || !face) return;
  const r = moodFor(pass.value);
  const changed = box.dataset.mood !== r.m || box.dataset.lv !== String(r.lv);
  box.dataset.mood = r.m;
  box.dataset.lv = String(r.lv);
  face.textContent = r.face;
  $('#moodText').textContent = r.text;
  if (changed) { face.classList.remove('pop'); void face.offsetWidth; face.classList.add('pop'); }
}

document.addEventListener('input', (e) => {
  if (e.target.id !== 'loginPass') return;
  syncMood();
  const er = $('.loginErr'); if (er) er.textContent = '';
});
document.addEventListener('change', (e) => { if (e.target.id === 'loginPass') syncMood(); });
// Chrome / Edge autofill does not fire "input", so detect it through a CSS animation hook
document.addEventListener('animationstart', (e) => { if (e.animationName === 'onAutoFill') syncMood(); });

document.addEventListener('submit', (e) => {
  if (e.target.id !== 'loginForm') return;
  e.preventDefault();
  const f = e.target;
  if (Auth.login(f.email.value, f.pass.value, f.keep.checked)) {
    Sound.tick();
    start();
  } else {
    $('.loginErr', f).textContent = 'Wrong email or password';
    f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake');
    f.pass.value = '';
    f.pass.focus();
    syncMood();
  }
});

// ── Light names: saved on the server / database, shared by every browser ──
// Called when names arrive from the server (first snapshot or a live update from another browser)
function applyNames(n) {
  names = n || {};
  store.set('lightNames', names);                       // cache for the next first paint
  if (location.hash === '#settings') return;            // never overwrite what is being typed
  $$('.dev').forEach((el) => {
    const ln = nameOf(el.dataset.floor, el.dataset.n);
    const fl = floorOf(el.dataset.floor)[1];
    $('h3', el).textContent = ln;
    $('.dsw', el).setAttribute('aria-label', `Turn all lamps of ${ln} on or off`);
    $$('.rsw', el).forEach((b, i) => b.setAttribute('aria-label', `${fl}, ${ln}, lamp ${i + 1}`));
  });
}

// First connection: if the server has no names yet, upload this browser's old local names once
function syncNames(serverNames) {
  const local = store.get('lightNames', {});
  const migrated = store.get('namesMigrated', false);
  store.set('namesMigrated', true);
  if (!migrated && !Object.keys(serverNames).length && Object.keys(local).length) {
    api('/api/names', 'PUT', { names: local })
      .then((r) => applyNames(r.names))
      .catch(() => applyNames(serverNames));
  } else {
    applyNames(serverNames);
  }
}

async function saveNames() {
  const next = {};
  $$('[data-name-key]').forEach((i) => { const v = i.value.trim(); if (v) next[i.dataset.nameKey] = v; });
  try {
    const r = await api('/api/names', 'PUT', { names: next });
        names = r.names;
    store.set('lightNames', names);
    paintSettings();
    toast('Names saved');
  } catch (e) { toast(e.message, true); }
}

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-set-save]')) return saveNames();
  if (e.target.closest('[data-set-reset]')) {
    if (!confirm('Reset all light names to default?')) return;
    api('/api/names', 'PUT', { names: {} }).then((r) => {
      names = r.names;
      store.set('lightNames', names);
            $('#app').innerHTML = settingsView();
      paintSettings();
      toast('Names reset');
    }).catch((err) => toast(err.message, true));
    return;
  }
  if (e.target.closest('[data-logout]')) {
    Auth.logout();
    location.hash = '';
    return route();
  }
  const eye = e.target.closest('[data-showpass]');
  if (eye) {
    const i = eye.previousElementSibling;
    const show = i.type === 'password';
    i.type = show ? 'text' : 'password';
    eye.textContent = show ? 'Hide' : 'Show';
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.dataset && e.target.dataset.nameKey) saveNames();
});

document.addEventListener('submit', (e) => {
  if (e.target.id !== 'settingsLockForm') return;
  e.preventDefault();
  const f = e.target, inp = $('#settingsPass', f);
  if (inp.value === SETTINGS_PASS) {
    settingsOk = true;
    Sound.tick();
    route();
  } else {
    $('.loginErr', f).textContent = 'Wrong settings password';
    f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake');
    inp.value = ''; inp.focus();
  }
});

// ── Live connection ──────────────────────────────────────────
function setConn(up) {
  const p = $('#conn');
  p.dataset.s = up ? 'live' : 'demo';
  p.textContent = up ? 'Live' : 'Demo mode';
}

let retry = 0;
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws.onopen = () => { retry = 0; };
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.type === 'snapshot') {
      m.devices.forEach((d) => devices.set(`${d.floor}/${d.light}`, d));
      schedules = m.schedules || {};
      setConn(m.mqtt);
      refreshSched();
      syncNames(m.names || {});
    } else if (m.type === 'names') {
      applyNames(m.names);
    } else if (m.type === 'device') {
      devices.set(`${m.device.floor}/${m.device.light}`, m.device);
    } else if (m.type === 'broker') {
      setConn(m.mqtt);
    } else if (m.type === 'schedules') {
      schedules = m.schedules;
      refreshSched();
    }
    patch();
  };
  ws.onclose = () => {
    const p = $('#conn'); p.dataset.s = 'down'; p.textContent = 'Reconnecting';
    setTimeout(connect, Math.min(1000 * 2 ** retry++, 10000));
  };
}
let started = false;
function start() {
  route();
  if (Auth.ok() && !started) { started = true; connect(); }
}
window.addEventListener('hashchange', route);
start();