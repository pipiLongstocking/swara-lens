// @ts-check
// Wires the page together: the song library, the player controls, and the
// editors for Sa, scale and tempo.

import { Engine } from './engine.js';
import { View, Minimap } from './view.js';
import { Lens } from './lens.js';
import { Song } from './model.js';
import { initHome } from './home.js';
import { api, decodeAnalysis, fmtTime, loadPrefs, savePrefs } from './store.js';
import { swaraHtml, noteName, harmoniumName, noteWithOctave, mod12, ORNAMENT_INFO } from './swara.js';

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const input = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (document.getElementById(id));
const esc = (/** @type {any} */ s) => String(s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));

const prefs = loadPrefs();
const save = () => savePrefs(prefs);

const engine = new Engine();
const view = new View(/** @type {HTMLCanvasElement} */ ($('view')), engine, {
  onSeek: (t) => engine.seek(t),
  onLoop: (a, b) => selectRegion(a, b),
  onOrnament: (o) => selectOrnament(o),
  onUserScroll: () => { if (engine.playing && view.follow) setFollow(false); },
});
const minimap = new Minimap(/** @type {HTMLCanvasElement} */ ($('minimap')), engine, view, {
  onSeek: (t) => { engine.seek(t); setFollow(true); view.centerOn(t); },
  onUserScroll: () => { if (engine.playing && view.follow) setFollow(false); },
});
const lens = new Lens($('lens'), engine, view, {
  prefs, save, toast: (s) => toast(s),
  bookmark: (r) => addBookmark(r),
  closed: () => { view.selected = null; markOrnament(); },
  needMic: () => setMic(true),
});
view.snap = prefs.snap;

/** @type {Song|null} */
let song = null;
let loadToken = 0;
/** @type {number|null} loop start waiting for its end */
let pendingA = null;
/** ornament types hidden in the finder */
const hiddenTypes = new Set();
/** @type {Promise<any[]>|null} */
let scalesPromise = null;

// ------------------------------------------------------------------ toast

let toastTimer = 0;
function toast(text, isError = false) {
  const t = $('toast');
  t.textContent = text;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { t.hidden = true; }, isError ? 5200 : 2600);
}

// ================================================================= library

let songsKey = '';
/** @type {Map<string,string>} jobs seen running on the last poll */
let knownJobs = new Map();
let pollTimer = 0;

async function refreshLibrary() {
  clearTimeout(pollTimer);
  let data;
  try {
    data = await api.songs();
  } catch {
    $('songCount').textContent = 'Cannot reach the Swara Lens server. Start it again with ./run.sh';
    pollTimer = window.setTimeout(refreshLibrary, 3000);
    return;
  }
  renderSongs(data.songs);
  renderJobs(data.jobs);
  const running = data.jobs.filter((/** @type {any} */ j) => j.status !== 'error');
  for (const [id, title] of knownJobs) {
    if (!data.jobs.some((/** @type {any} */ j) => j.id === id) && data.songs.some((/** @type {any} */ s) => s.id === id)) {
      toast(`${title} is ready`);
    }
  }
  knownJobs = new Map(running.map((/** @type {any} */ j) => [j.id, j.title]));
  if (running.length && !$('library').hidden) pollTimer = window.setTimeout(refreshLibrary, 1000);
}

/** @param {any[]} songs */
function renderSongs(songs) {
  const key = JSON.stringify(songs);
  if (key === songsKey) return;
  songsKey = key;
  const own = songs.filter((s) => !s.demo).length;
  $('songCount').textContent = own ? `${own} analysed` : '';
  const box = $('songs');
  box.innerHTML = '';
  for (const s of songs) {
    const card = document.createElement('div');
    card.className = 'song';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    const tags = [];
    if (s.demo) tags.push('<span class="tagc demo">Demo</span>');
    tags.push(`<span class="tagc">${fmtTime(s.duration)}</span>`);
    if (s.sa) tags.push(`<span class="tagc">Sa ${esc(s.sa)}</span>`);
    if (s.scale) tags.push(`<span class="tagc">${esc(s.scale)}</span>`);
    if (s.bpm) tags.push(`<span class="tagc">${Math.round(s.bpm)} BPM</span>`);
    if (s.ornaments !== undefined) tags.push(`<span class="tagc">${s.ornaments} ornaments</span>`);
    card.innerHTML = `<h3>${esc(s.title)}</h3><div class="meta">${tags.join('')}</div>`;
    const open = () => { location.hash = `song=${s.id}`; };
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === card) open(); });
    if (!s.demo) {
      const rm = document.createElement('button');
      rm.className = 'remove';
      rm.textContent = '×';
      rm.title = 'Remove this song';
      rm.setAttribute('aria-label', `Remove ${s.title}`);
      let armed = 0;
      rm.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!armed) {
          rm.classList.add('confirm');
          rm.textContent = 'Remove?';
          armed = window.setTimeout(() => { armed = 0; rm.classList.remove('confirm'); rm.textContent = '×'; }, 3500);
          return;
        }
        clearTimeout(armed);
        try { await api.remove(s.id); toast('Removed'); } catch (err) { toast(String(/** @type {Error} */ (err).message), true); }
        refreshLibrary();
      });
      card.appendChild(rm);
    }
    box.appendChild(card);
  }
  if (!songs.length) box.innerHTML = '<p class="empty-shelf">No songs yet. Drop one above to begin.</p>';
}

/** @param {any[]} jobs */
function renderJobs(jobs) {
  const box = $('jobs');
  const ids = jobs.map((j) => `${j.id}:${j.status}`).join('|');
  if (box.dataset.ids !== ids) {
    box.dataset.ids = ids;
    box.innerHTML = '';
    for (const j of jobs) {
      const d = document.createElement('div');
      d.className = `job${j.status === 'error' ? ' error' : ''}`;
      d.dataset.id = j.id;
      d.innerHTML = `<div class="top"><h3>${esc(j.title)}</h3><span class="stage-name"></span>`
        + (j.status === 'queued' ? '<button class="unqueue">Remove</button>' : '') + '</div>'
        + (j.status === 'error' ? '<button class="dismiss">Dismiss</button>' : '<div class="bar"><i></i></div>');
      d.querySelector('.dismiss')?.addEventListener('click', async () => {
        await api.removeJob(j.id).catch(() => {});
        refreshLibrary();
      });
      const unqueue = d.querySelector('.unqueue');
      unqueue?.setAttribute('aria-label', `Remove ${j.title} from the queue`);
      unqueue?.addEventListener('click', async () => {
        try {
          await api.removeJob(j.id);
          knownJobs.delete(j.id);
          toast('Removed from the queue');
        } catch (err) {
          // its turn came between the last look and the click
          toast(String(/** @type {Error} */ (err).message), true);
        }
        refreshLibrary();
      });
      box.appendChild(d);
    }
  }
  for (const j of jobs) {
    const d = /** @type {HTMLElement|null} */ (box.querySelector(`[data-id="${j.id}"]`));
    if (!d) continue;
    const label = /** @type {HTMLElement} */ (d.querySelector('.stage-name'));
    if (j.status === 'error') {
      label.textContent = `Could not analyse this file: ${j.error || 'unknown error'}`;
    } else {
      label.textContent = j.status === 'queued' ? 'Waiting its turn' : `${j.stage} · ${Math.round(j.progress * 100)}%`;
      const bar = /** @type {HTMLElement} */ (d.querySelector('.bar i'));
      bar.style.width = j.status === 'queued' ? '0' : `${Math.max(2, j.progress * 100)}%`;
    }
  }
}

/** @param {File|undefined|null} file */
async function uploadFile(file) {
  if (!file) return;
  const label = /** @type {HTMLElement} */ ($('drop').querySelector('strong'));
  const was = 'Drop a song here';
  try {
    label.textContent = 'Uploading…';
    await api.upload(file, (f) => { label.textContent = `Uploading… ${Math.round(f * 100)}%`; });
    knownJobs.set('pending', file.name);
  } catch (err) {
    toast(String(/** @type {Error} */ (err).message), true);
  }
  label.textContent = was;
  input('file').value = '';
  refreshLibrary();
}

function bindLibrary() {
  const drop = $('drop');
  input('file').addEventListener('change', () => uploadFile(input('file').files?.[0]));
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input('file').click(); } });
  // a file dropped anywhere on the page must never navigate away from the app
  let depth = 0;
  document.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; drop.classList.add('over'); });
  document.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) drop.classList.remove('over'); });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    drop.classList.remove('over');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (!$('library').hidden) uploadFile(file);
    else toast('Go back to your songs to add another one.');
  });
}

// ================================================================== player

const home = initHome();

function show(/** @type {'library'|'player'} */ which) {
  $('library').hidden = which !== 'library';
  $('player').hidden = which !== 'player';
  window.scrollTo(0, 0);
  if (which === 'library') home.start(); else home.stop();
}

/** @param {string} id */
async function openSong(id) {
  const token = ++loadToken;
  closePopover();
  show('player');
  $('loading').hidden = false;
  $('loadingText').textContent = 'Opening…';
  $('title').textContent = '';
  const stale = () => token !== loadToken;
  try {
    await engine.init();
    scalesPromise = scalesPromise || api.scales();
    const [a, user, scales] = await Promise.all([api.analysis(id), api.user(id), scalesPromise]);
    if (stale()) return;
    const s = new Song(decodeAnalysis(a), user || {}, scales);
    s.notation = prefs.notation;
    const got = [0, 0];
    const progress = (/** @type {number} */ i) => (/** @type {number} */ f) => {
      got[i] = f;
      if (!stale()) $('loadingText').textContent = `Loading the audio… ${Math.round((got[0] + got[1]) * 50)}%`;
    };
    const [v, b] = await Promise.all([api.audio(id, 'vocals.flac', progress(0)), api.audio(id, 'backing.flac', progress(1))]);
    if (stale()) return;
    $('loadingText').textContent = 'Getting ready…';
    await engine.load(v, b, { hop: s.hop, exact: s.smooth, steps: s.steps, plain: s.plain, energy: s.energy });
    if (stale()) return;

    song = s;
    pendingA = null;
    hiddenTypes.clear();
    view.setSong(s);
    view.pps = 150;
    minimap.setSong(s);
    lens.setSong(s);
    setFollow(true);
    engine.setRate(1);
    engine.setTranspose(s.transpose);
    applyTuning();
    for (const k of /** @type {const} */ (['voice', 'guide', 'backing', 'click', 'drone'])) engine.setVolume(k, prefs.volumes[k]);
    setListen(prefs.listen);
    setGuideStyle(prefs.guideStyle);
    setLine(prefs.exactLine);
    setToggle('droneBtn', false);
    setToggle('clickBtn', false);
    engine.setClick(false);
    engine.setDrone(false);
    /** @type {HTMLSelectElement} */ ($('notation')).value = prefs.notation;
    $('timeDur').textContent = fmtTime(s.duration);
    updateFacts();
    renderOrnaments();
    renderBookmarks();
    syncTransport();
    syncLoop();
    $('loading').hidden = true;
  } catch (err) {
    if (stale()) return;
    console.error(err);
    toast(`Could not open this song: ${/** @type {Error} */ (err).message}`, true);
    location.hash = '';
  }
}

async function closeSong() {
  loadToken++;
  closePopover();
  flushSave();
  lens.close();
  if (engine.ctx) {
    await setMic(false);
    engine.setClick(false);
    await engine.unload();
  }
  song = null;
  view.song = null;
  minimap.song = null;
  document.title = 'Swara Lens';
  show('library');
  refreshLibrary();
}

function route() {
  const m = location.hash.match(/^#song=([a-z0-9][a-z0-9-]*)$/);
  if (m) {
    if (!song || song.id !== m[1]) openSong(m[1]);
  } else if (!$('player').hidden) closeSong();
  else refreshLibrary();
}

function applyTuning() {
  if (!song) return;
  engine.setSa(song.saHz);
  engine.setBeats(song.beats, song.accents);
}

// ---------------------------------------------------------- saving edits

let saveTimer = 0;
function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flushSave, 500);
}
function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (song) api.saveUser(song.id, song.userData()).catch(() => toast('Could not save your changes.', true));
}

// ------------------------------------------------------------ header facts

function updateFacts() {
  const s = song;
  if (!s) return;
  if ($('title').contentEditable !== 'true') $('title').textContent = s.title;
  document.title = `${s.title} · Swara Lens`;
  const sa = noteName(s.saPc);
  const mine = noteName(s.saPc + s.transpose);
  $('saVal').textContent = s.transpose ? `${sa} → ${mine}` : sa;
  $('factSa').title = `Sa is ${noteWithOctave(s.saMidi)} (${harmoniumName(s.saPc)} on a harmonium). Click to change.`;
  const sc = s.scale;
  $('scaleVal').textContent = s.notation === 'carnatic' ? sc.mela : s.notation === 'western' ? `${sa} ${sc.western}` : sc.thaat;
  $('bpmVal').textContent = s.bpm ? `${Math.round(s.bpm)} BPM` : '–';
  $('transVal').textContent = s.transpose
    ? `Sa = ${mine} (${s.transpose > 0 ? '+' : '−'}${Math.abs(s.transpose)})` : 'Original key';
}

/** Everything that shows swara names is redrawn after Sa or the notation changes. */
function namesChanged() {
  updateFacts();
  renderOrnaments();
  lens.refresh();
  refreshPopover();
}

// --------------------------------------------------------------- popovers

/** @type {{anchor:HTMLElement, render:(box:HTMLElement)=>void}|null} */
let pop = null;

/** @param {HTMLElement} anchor @param {(box:HTMLElement)=>void} render @param {{dark?:boolean}} [opt] */
function openPopover(anchor, render, opt = {}) {
  const same = pop && pop.anchor === anchor;
  closePopover();
  if (same) return;
  pop = { anchor, render };
  const box = $('popover');
  box.className = `popover${opt.dark ? ' dark' : ''}`;
  box.hidden = false;
  anchor.classList.add('open');
  render(box);
  placePopover();
}

function placePopover() {
  if (!pop) return;
  const box = $('popover');
  const r = pop.anchor.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  let top = r.bottom + 8;
  if (top + b.height > window.innerHeight - 8) top = Math.max(8, r.top - b.height - 8);
  const left = Math.max(12, Math.min(window.innerWidth - b.width - 12, r.left));
  box.style.top = `${top}px`;
  box.style.left = `${left}px`;
}

function refreshPopover() {
  if (!pop) return;
  pop.render($('popover'));
  placePopover();
}

function closePopover() {
  if (!pop) return;
  pop.anchor.classList.remove('open');
  pop = null;
  $('popover').hidden = true;
}

/** @param {HTMLElement} box */
function renderSaPopover(box) {
  const s = song;
  if (!s) return;
  const cands = /** @type {{pc:number,score:number}[]} */ (s.a.tonic.candidates || []);
  const top = Math.max(0.01, ...cands.map((c) => c.score));
  const changed = s.saK !== s.autoSaK;
  box.innerHTML = `
    <h3>Sa is ${noteName(s.saPc)} <span class="muted" style="font:400 13px var(--sans)">· ${harmoniumName(s.saPc)}</span></h3>
    <p>Every swara name is measured from Sa. If the names look wrong, pick another Sa: everything is relabelled at once.</p>
    <div class="sub">Best guesses from the song</div>
    <div class="cands">${cands.map((c) => `
      <button class="cand-row" data-pc="${c.pc}"><b>${noteName(c.pc)}</b>
        <span class="meter"><i style="width:${Math.round((c.score / top) * 100)}%"></i></span>
        <span class="muted">${Math.round(c.score * 100)}</span></button>`).join('')}</div>
    <div class="sub">Any note</div>
    <div class="keys12">${Array.from({ length: 12 }, (_, pc) => `
      <button data-pc="${pc}" class="${pc === s.saPc ? 'on' : ''}${cands.some((c) => c.pc === pc) ? ' cand' : ''}">${noteName(pc)}</button>`).join('')}</div>
    <div class="sub">Check by ear</div>
    <div class="pop-row">
      <button class="btn${engine.droneOn ? ' on' : ''}" data-act="drone">${engine.droneOn ? 'Stop the Sa drone' : 'Play the Sa drone'}</button>
      ${changed ? '<button class="btn" data-act="reset">Back to the detected Sa</button>' : ''}
    </div>`;
  box.querySelectorAll('[data-pc]').forEach((b) => b.addEventListener('click', () => {
    s.setSaPc(Number(/** @type {HTMLElement} */ (b).dataset.pc));
    saChanged();
  }));
  box.querySelector('[data-act="drone"]')?.addEventListener('click', () => { setDrone(!engine.droneOn); refreshPopover(); });
  box.querySelector('[data-act="reset"]')?.addEventListener('click', () => {
    s.saK = s.autoSaK;
    s.setBeatGrid({});
    saChanged();
  });
}

function saChanged() {
  applyTuning();
  minimap.invalidate();
  namesChanged();
  queueSave();
}

/** @param {HTMLElement} box */
function renderScalePopover(box) {
  const s = song;
  if (!s) return;
  const sc = s.scale;
  const sa = noteName(s.saPc);
  const max = Math.max(0.01, ...sc.share);
  const rows = [];
  for (let i = 0; i < 12; i++) {
    const share = sc.share[i];
    const inScale = sc.inScale[i];
    if (!inScale && share < 0.005) continue;
    const cls = `share${!inScale ? ' out' : ''}${share < 0.005 ? ' dim' : ''}`;
    rows.push(`<div class="${cls}"><span>${swaraHtml(i, s.notation, s.saPc)}</span>
      <span class="meter"><i style="width:${Math.round((share / max) * 100)}%"></i></span>
      <span class="pct">${share >= 0.005 ? `${Math.round(share * 100)}%` : '–'}</span></div>`);
  }
  const extras = sc.extra.length
    ? `<p style="margin:12px 0 0">Swaras in amber are sung in the song but lie outside ${esc(sc.thaat)}.</p>` : '';
  box.innerHTML = `
    <h3>${esc(sc.thaat)} thaat</h3>
    <p>Carnatic: ${esc(sc.mela)} · Western: ${sa} ${esc(sc.western)}.<br>The closest parent scale to the swaras that are actually sung. It is not a raga name.</p>
    <div class="sub">How much each swara is sung</div>
    ${rows.join('')}${extras}`;
}

const CYCLES = [3, 4, 6, 7, 8, 10, 12, 16];

/** @param {HTMLElement} box */
function renderTempoPopover(box) {
  const s = song;
  if (!s) return;
  const mul = (/** @type {number} */ m, /** @type {string} */ label, /** @type {string} */ tip) => (
    `<button class="btn${Math.abs(s.bpmMul - m) < 0.01 ? ' on' : ''}" data-mul="${m}" title="${tip}">${label}</button>`);
  box.innerHTML = `
    <h3>${s.bpm ? `${Math.round(s.bpm)} beats a minute` : 'No steady beat found'}</h3>
    <p>Beat finders often land on a multiple of the beat you feel. If the lines look too fast or too slow, pick another. The click follows.</p>
    <div class="sub">Tempo</div>
    <div class="pop-row">${mul(0.5, '½×', 'Half as fast')}${mul(2 / 3, '⅔×', 'For songs that swing in threes (6/8)')}${mul(1, 'As found', 'The tempo the analyser found')}${mul(1.5, '1½×', 'For songs that swing in threes (6/8)')}${mul(2, '2×', 'Twice as fast')}</div>
    <div class="sub">Beats in a cycle</div>
    <div class="pop-row">${CYCLES.map((c) => `<button class="btn${s.cycle === c ? ' on' : ''}" data-cycle="${c}">${c}</button>`).join('')}</div>
    <div class="sub">Where the cycle starts</div>
    <div class="pop-row"><button class="btn" data-act="one">Beat 1 is at the playhead</button></div>`;
  const done = () => { engine.setBeats(s.beats, s.accents); updateFacts(); queueSave(); refreshPopover(); };
  box.querySelectorAll('[data-mul]').forEach((b) => b.addEventListener('click', () => {
    s.setBeatGrid({ bpmMul: Number(/** @type {HTMLElement} */ (b).dataset.mul) });
    done();
  }));
  box.querySelectorAll('[data-cycle]').forEach((b) => b.addEventListener('click', () => {
    s.setBeatGrid({ cycle: Number(/** @type {HTMLElement} */ (b).dataset.cycle) });
    done();
  }));
  box.querySelector('[data-act="one"]')?.addEventListener('click', () => {
    s.setBeatOneAt(engine.position());
    done();
    toast('Beat 1 moved to the playhead');
  });
}

const MIX = /** @type {const} */ ([['voice', 'Singer'], ['guide', 'Guide'], ['backing', 'Music'], ['click', 'Click'], ['drone', 'Drone']]);

/** @param {HTMLElement} box */
function renderMixPopover(box) {
  box.innerHTML = `<h3>Volumes</h3><div class="mix" style="margin-top:12px">${MIX.map(([k, label]) => `
    <span>${label}</span><input type="range" min="0" max="100" value="${Math.round(prefs.volumes[k] * 100)}" data-vol="${k}" aria-label="${label} volume">`).join('')}</div>`;
  box.querySelectorAll('[data-vol]').forEach((el) => el.addEventListener('input', () => {
    const k = /** @type {'voice'|'guide'|'backing'|'click'|'drone'} */ (/** @type {HTMLElement} */ (el).dataset.vol);
    const v = Number(/** @type {HTMLInputElement} */ (el).value) / 100;
    prefs.volumes[k] = v;
    engine.setVolume(k, v);
    save();
  }));
}

// ---------------------------------------------------------------- controls

function setToggle(/** @type {string} */ id, /** @type {boolean} */ on) {
  $(id).classList.toggle('on', on);
  $(id).setAttribute('aria-pressed', String(on));
}

function setSeg(/** @type {string} */ id, /** @type {string} */ attr, /** @type {string} */ value) {
  $(id).querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset[attr] === value));
}

/** @param {string} mode */
function setListen(mode) {
  if (!['voice', 'both', 'guide'].includes(mode)) mode = 'voice';
  prefs.listen = mode;
  save();
  engine.setListen(/** @type {any} */ (mode));
  view.showGuide = mode !== 'voice';
  setSeg('listen', 'listen', mode);
  $('guideGroup').classList.toggle('off', mode === 'voice');
}

/** @param {number} style */
function setGuideStyle(style) {
  style = Math.max(0, Math.min(2, Math.round(style) || 0));
  prefs.guideStyle = style;
  save();
  engine.setGuideStyle(style);
  view.guideStyle = style;
  setSeg('guideStyle', 'style', String(style));
}

/** Draw the melody smoothed to its swaras, or exactly as sung. */
function setLine(/** @type {boolean} */ exact) {
  prefs.exactLine = !!exact;
  save();
  if (song) song.setExact(prefs.exactLine);
  setSeg('lineStyle', 'line', prefs.exactLine ? 'exact' : 'smooth');
}

function setDrone(/** @type {boolean} */ on) {
  engine.setDrone(on);
  setToggle('droneBtn', on);
}

function setClick(/** @type {boolean} */ on) {
  engine.setClick(on);
  setToggle('clickBtn', on);
}

let micHintShown = false;
/** @param {boolean} on @returns {Promise<boolean>} */
async function setMic(on) {
  if (on && !engine.micOn) {
    try {
      await engine.enableMic();
    } catch {
      toast('The microphone is not available. Allow it for this page to sing along.', true);
    }
    if (engine.micOn && !micHintShown) {
      micHintShown = true;
      toast('Wear headphones, so the microphone hears only you.');
    }
  } else if (!on && engine.micOn) {
    engine.disableMic();
    view.mic = [];
  }
  setToggle('micBtn', engine.micOn);
  return engine.micOn;
}

function setFollow(/** @type {boolean} */ on) {
  view.follow = on;
  if (on) view.autoPitch = true;
  $('followBtn').hidden = on;
}

function setSpeed(/** @type {number} */ pct) {
  engine.setRate(Math.max(25, Math.min(100, pct)) / 100);
}

function changeTranspose(/** @type {number} */ d) {
  if (!song) return;
  song.transpose = Math.max(-7, Math.min(7, song.transpose + d));
  engine.setTranspose(song.transpose);
  updateFacts();
  queueSave();
}

function setNotation(/** @type {string} */ n) {
  prefs.notation = n;
  save();
  if (song) song.notation = n;
  namesChanged();
}

function syncTransport() {
  const on = engine.playing;
  $('play').classList.toggle('on', on);
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
}

function syncRate() {
  const pct = Math.round(engine.rate * 100);
  input('speed').value = String(pct);
  $('speedVal').textContent = `${pct}%`;
  $('speedPresets').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.speed) === pct));
}

function syncLoop() {
  const loop = engine.loop;
  const on = !!loop && engine.loopOn;
  /** @type {HTMLButtonElement} */ ($('loopOn')).disabled = !loop;
  /** @type {HTMLButtonElement} */ ($('loopClear')).disabled = !loop;
  setToggle('loopOn', on);
  const len = loop ? loop.b - loop.a : 0;
  $('loopLen').textContent = loop ? `${len.toFixed(len < 10 ? 2 : 1)} s` : '';
}

// ------------------------------------------------------------------ loops

function phraseAt(/** @type {number} */ t) {
  if (!song) return null;
  return song.phrases.find((p) => t >= p[0] && t < p[1]) || song.phrases.find((p) => p[0] > t) || null;
}

function loopStartHere() {
  if (!song) return;
  const t = engine.position();
  const loop = engine.loop;
  if (loop && t < loop.b - 0.1) {
    engine.setLoop(t, loop.b);
    view.selected = null;
    markOrnament();
  } else {
    pendingA = t;
    toast(`Loop starts at ${fmtTime(t, true)}. Now set the end.`);
  }
}

function loopEndHere() {
  if (!song) return;
  const t = engine.position();
  const a = pendingA ?? (engine.loop ? engine.loop.a : (phraseAt(t - 0.01)?.[0] ?? Math.max(0, t - 4)));
  if (t <= a + 0.1) { toast('The end has to come after the start.'); return; }
  pendingA = null;
  selectRegion(Math.min(a, t), t);
}

function loopPhrase() {
  const p = phraseAt(engine.position());
  if (p) selectRegion(p[0], p[1]);
}

function clearLoop() {
  pendingA = null;
  engine.clearLoop();
}

/** Loop any passage and show it in the lens. */
function selectRegion(/** @type {number} */ a, /** @type {number} */ b) {
  if (!song) return;
  view.selected = null;
  markOrnament();
  engine.setLoop(a, b, { jump: true });
  lens.open({ a, b });
  $('side').scrollTop = 0;
  if (!engine.playing) reveal(a, b);
}

/** @param {any} o */
function selectOrnament(o) {
  if (!song) return;
  view.selected = o;
  engine.setLoop(o.c0, o.c1, { jump: true });
  lens.open({ a: o.c0, b: o.c1, ornament: o });
  $('side').scrollTop = 0;
  // an ornament lasts a fraction of a second: zoom in until it can be read
  const len = Math.max(0.2, o.c1 - o.c0);
  if (len * view.pps < view.plotW * 0.25) view.pps = Math.min(700, (view.plotW * 0.25) / len);
  reveal(o.c0, o.c1);
  markOrnament();
}

/** Scroll the view so [a, b] can be seen. */
function reveal(/** @type {number} */ a, /** @type {number} */ b) {
  const span = view.plotW / view.pps;
  if (a < view.t0 + span * 0.04 || b > view.t0 + span * 0.96) view.centerOn((a + b) / 2 - Math.min(span, b - a) / 2, 0.2);
}

// -------------------------------------------------------- ornament finder

function visibleOrnaments() {
  return song ? song.ornaments.filter((o) => !hiddenTypes.has(o.type)) : [];
}

function renderOrnaments() {
  const s = song;
  if (!s) return;
  /** @type {Record<string, number>} */
  const counts = {};
  for (const o of s.ornaments) counts[o.type] = (counts[o.type] || 0) + 1;
  $('ornFilters').innerHTML = Object.keys(ORNAMENT_INFO).filter((t) => counts[t]).map((t) => (
    `<button class="filter${hiddenTypes.has(t) ? '' : ' on'}" data-type="${t}" title="${esc(ORNAMENT_INFO[t].hint)}">${ORNAMENT_INFO[t].label}<span class="n">${counts[t]}</span></button>`)).join('');
  const list = visibleOrnaments();
  if (prefs.sort === 'level') list.sort((x, y) => y.level - x.level || y.rate - x.rate || x.t0 - y.t0);
  setSeg('ornSort', 'sort', prefs.sort === 'level' ? 'level' : 'time');
  const total = s.ornaments.length;
  $('ornCount').textContent = list.length === total ? String(total) : `${list.length} of ${total}`;
  if (!total) {
    $('ornList').innerHTML = '<p class="muted empty" style="padding:0 8px">No ornaments were found in this song.</p>';
    return;
  }
  $('ornList').innerHTML = list.map((o) => {
    const sw = o.anchors.map((/** @type {number[]} */ p) => swaraHtml(Math.round(p[1]) - s.saK, s.notation, s.saPc)).join(' ');
    const dots = Array.from({ length: 5 }, (_, i) => `<i class="${i < o.level ? 'f' : ''}"></i>`).join('');
    return `<button class="orn${view.selected === o ? ' on' : ''}" data-i="${o.index}" title="${esc(ORNAMENT_INFO[o.type].hint)}">
      <span class="t">${fmtTime(o.t0)}</span><span class="kind">${ORNAMENT_INFO[o.type].label}</span>
      <span class="sw-line">${sw}</span><span class="dots" aria-label="difficulty ${o.level} of 5">${dots}</span></button>`;
  }).join('');
}

function markOrnament() {
  const sel = view.selected;
  $('ornList').querySelectorAll('.orn').forEach((el) => {
    const on = !!sel && Number(/** @type {HTMLElement} */ (el).dataset.i) === sel.index;
    el.classList.toggle('on', on);
    if (on) {
      const box = $('ornList');
      const r = /** @type {HTMLElement} */ (el);
      if (r.offsetTop < box.scrollTop || r.offsetTop + r.offsetHeight > box.scrollTop + box.clientHeight) {
        box.scrollTop = r.offsetTop - box.clientHeight / 2;
      }
    }
  });
}

function stepOrnament(/** @type {number} */ dir) {
  const list = visibleOrnaments();
  if (!list.length) return;
  const sel = view.selected;
  let i = sel ? list.indexOf(sel) : -1;
  if (i >= 0) i += dir;
  else {
    const t = engine.position();
    i = dir > 0 ? list.findIndex((o) => o.t0 > t) : list.length - 1 - [...list].reverse().findIndex((o) => o.t1 < t);
    if (i < 0 || i >= list.length) i = dir > 0 ? 0 : list.length - 1;
  }
  if (i >= 0 && i < list.length) selectOrnament(list[i]);
}

// --------------------------------------------------------------- bookmarks

/** @param {{a:number,b:number,ornament:any|null}} region */
function addBookmark(region) {
  const s = song;
  if (!s) return;
  if (s.bookmarks.some((b) => Math.abs(b.a - region.a) < 0.01 && Math.abs(b.b - region.b) < 0.01)) {
    toast('Already in your bookmarks');
    return;
  }
  const o = region.ornament;
  const name = o ? `${ORNAMENT_INFO[o.type].label} · ${s.notate(o.anchors.slice(0, 5))}`
    : (s.notateRange(region.a, region.b).split(' ').slice(0, 6).join(' ') || 'Passage');
  s.bookmarks.push({ name, a: region.a, b: region.b });
  s.bookmarks.sort((x, y) => x.a - y.a);
  renderBookmarks();
  queueSave();
  toast('Bookmark saved');
}

function renderBookmarks() {
  const s = song;
  if (!s) return;
  const box = $('bmList');
  box.innerHTML = '';
  $('bmEmpty').hidden = s.bookmarks.length > 0;
  s.bookmarks.forEach((bm, i) => {
    const row = document.createElement('div');
    row.className = 'bm';
    row.innerHTML = `<button class="go" title="Loop this passage. Double-click to rename."><span class="t">${fmtTime(bm.a)}</span><span class="name"></span></button>
      <button class="del" aria-label="Delete bookmark" title="Delete">×</button>`;
    /** @type {HTMLElement} */ (row.querySelector('.name')).textContent = bm.name;
    const go = /** @type {HTMLElement} */ (row.querySelector('.go'));
    let clickTimer = 0;
    go.addEventListener('click', () => {
      clearTimeout(clickTimer);
      clickTimer = window.setTimeout(() => {
        const o = s.ornaments.find((x) => Math.abs(x.c0 - bm.a) < 0.01 && Math.abs(x.c1 - bm.b) < 0.01);
        if (o) selectOrnament(o); else selectRegion(bm.a, bm.b);
      }, 220);
    });
    go.addEventListener('dblclick', () => {
      clearTimeout(clickTimer);
      const field = document.createElement('input');
      field.value = bm.name;
      field.maxLength = 80;
      go.replaceWith(field);
      field.focus();
      field.select();
      let done = false;
      const finish = (/** @type {boolean} */ keep) => {
        if (done) return;
        done = true;
        const v = field.value.trim();
        if (keep && v) { bm.name = v; queueSave(); }
        renderBookmarks();
      };
      field.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
        e.stopPropagation();
      });
      field.addEventListener('blur', () => finish(true));
    });
    row.querySelector('.del')?.addEventListener('click', () => {
      s.bookmarks.splice(i, 1);
      renderBookmarks();
      queueSave();
    });
    box.appendChild(row);
  });
}

// ------------------------------------------------------------------ wiring

function bindPlayer() {
  $('back').addEventListener('click', () => { location.hash = ''; });
  $('play').addEventListener('click', () => engine.toggle());
  $('followBtn').addEventListener('click', () => setFollow(true));

  input('speed').addEventListener('input', () => setSpeed(Number(input('speed').value)));
  input('speed').addEventListener('change', () => input('speed').blur());
  $('speedPresets').addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('button');
    if (b) setSpeed(Number(b.dataset.speed));
  });

  $('loopA').addEventListener('click', loopStartHere);
  $('loopB').addEventListener('click', loopEndHere);
  $('loopOn').addEventListener('click', () => engine.setLoopOn(!engine.loopOn));
  $('loopPhrase').addEventListener('click', loopPhrase);
  $('loopClear').addEventListener('click', clearLoop);

  $('listen').addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('button');
    if (b) setListen(b.dataset.listen || 'voice');
  });
  $('guideStyle').addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('button');
    if (!b) return;
    setGuideStyle(Number(b.dataset.style));
    if (prefs.listen === 'voice') setListen('both');     // choosing what the guide plays means you want to hear it
  });
  $('lineStyle').addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('button');
    if (b) setLine(b.dataset.line === 'exact');
  });
  $('droneBtn').addEventListener('click', () => setDrone(!engine.droneOn));
  $('clickBtn').addEventListener('click', () => setClick(!engine.clickOn));
  $('micBtn').addEventListener('click', () => setMic(!engine.micOn));
  $('transDown').addEventListener('click', () => changeTranspose(-1));
  $('transUp').addEventListener('click', () => changeTranspose(1));
  $('zoomOut').addEventListener('click', () => view.zoom(1 / 1.4));
  $('zoomIn').addEventListener('click', () => view.zoom(1.4));

  $('factSa').addEventListener('click', () => openPopover($('factSa'), renderSaPopover));
  $('factScale').addEventListener('click', () => openPopover($('factScale'), renderScalePopover));
  $('factBpm').addEventListener('click', () => openPopover($('factBpm'), renderTempoPopover));
  $('mixBtn').addEventListener('click', () => openPopover($('mixBtn'), renderMixPopover, { dark: true }));
  $('notation').addEventListener('change', () => {
    setNotation(/** @type {HTMLSelectElement} */ ($('notation')).value);
    $('notation').blur();
  });
  const help = /** @type {HTMLDialogElement} */ ($('help'));
  $('helpBtn').addEventListener('click', () => help.showModal());
  help.addEventListener('click', (e) => { if (e.target === help) help.close(); });

  document.addEventListener('pointerdown', (e) => {
    const t = /** @type {Node} */ (e.target);
    if (pop && !$('popover').contains(t) && !pop.anchor.contains(t)) closePopover();
  });
  window.addEventListener('resize', closePopover);

  // rename the song
  const title = $('title');
  title.addEventListener('dblclick', () => {
    if (!song) return;
    title.contentEditable = 'true';
    title.focus();
    document.getSelection()?.selectAllChildren(title);
  });
  title.addEventListener('keydown', (e) => {
    if (title.contentEditable !== 'true') return;
    if (e.key === 'Enter') { e.preventDefault(); title.blur(); }
    if (e.key === 'Escape') { title.textContent = song ? song.title : ''; title.blur(); }
  });
  title.addEventListener('blur', () => {
    if (title.contentEditable !== 'true') return;
    title.contentEditable = 'false';
    const v = (title.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (song && v && v !== song.title) { song.title = v; queueSave(); }
    updateFacts();
  });

  $('ornSort').addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('button');
    if (!b) return;
    prefs.sort = b.dataset.sort || 'time';
    save();
    renderOrnaments();
  });
  $('ornFilters').addEventListener('click', (e) => {
    const b = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-type]'));
    if (!b) return;
    const t = b.dataset.type || '';
    if (hiddenTypes.has(t)) hiddenTypes.delete(t); else hiddenTypes.add(t);
    renderOrnaments();
  });
  $('ornList').addEventListener('click', (e) => {
    const b = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (e.target).closest('.orn'));
    if (b && song) selectOrnament(song.ornaments[Number(b.dataset.i)]);
  });

  engine.addEventListener('transport', syncTransport);
  engine.addEventListener('rate', syncRate);
  engine.addEventListener('loop', syncLoop);

  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', () => { if (saveTimer) flushSave(); });
}

/** @param {KeyboardEvent} e */
function onKey(e) {
  if (!song || $('player').hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  if (/** @type {HTMLDialogElement} */ ($('help')).open) return;
  const t = /** @type {HTMLElement} */ (e.target);
  if (t.closest && t.closest('input:not([type=range]):not([type=checkbox]), select, textarea, [contenteditable="true"]')) return;
  const range = t instanceof HTMLInputElement && t.type === 'range';
  if (range && e.key.startsWith('Arrow')) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const cycle = (/** @type {string[]} */ arr, /** @type {string} */ cur) => arr[(arr.indexOf(cur) + 1) % arr.length];
  let used = true;
  switch (k) {
    case ' ':
      // a focused button would also fire on key-up: take focus away so Space only plays
      if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
      engine.toggle();
      break;
    case 'ArrowLeft': engine.seek(engine.position() - (e.shiftKey ? 0.25 : 2)); break;
    case 'ArrowRight': engine.seek(engine.position() + (e.shiftKey ? 0.25 : 2)); break;
    case '[': loopStartHere(); break;
    case ']': loopEndHere(); break;
    case 'l': if (engine.loop) engine.setLoopOn(!engine.loopOn); break;
    case 'p': loopPhrase(); break;
    case 'Escape':
      if (pop) closePopover();
      else if (lens.drill) lens.stopDrill();
      else if (engine.loop) { clearLoop(); view.selected = null; markOrnament(); }
      else if (!$('lens').hidden) { lens.close(); view.selected = null; markOrnament(); }
      break;
    case '-': case '_': setSpeed(Math.round(engine.rate * 100) - 5); break;
    case '=': case '+': setSpeed(Math.round(engine.rate * 100) + 5); break;
    case '1': setSpeed(25); break;
    case '2': setSpeed(50); break;
    case '3': setSpeed(75); break;
    case '4': setSpeed(100); break;
    case 'g': setListen(cycle(['voice', 'both', 'guide'], prefs.listen)); break;
    case 's':
      setGuideStyle((prefs.guideStyle + 1) % 3);
      if (prefs.listen === 'voice') setListen('both');
      break;
    case 'n': stepOrnament(1); break;
    case 'b': stepOrnament(-1); break;
    case 'd': setDrone(!engine.droneOn); break;
    case 'c': setClick(!engine.clickOn); break;
    case 'm': setMic(!engine.micOn); break;
    case 'z': view.zoom(1 / 1.4); break;
    case 'x': view.zoom(1.4); break;
    case 'f': setFollow(!view.follow); break;
    case 'r': setLine(!prefs.exactLine); break;
    case '?': /** @type {HTMLDialogElement} */ ($('help')).showModal(); break;
    default: used = false;
  }
  if (used) e.preventDefault();
}

// -------------------------------------------------------------- frame loop

let shownTime = '';
function frame() {
  requestAnimationFrame(frame);
  if (!song || $('player').hidden) return;
  engine.tick();
  view.draw();
  minimap.draw();
  lens.draw();
  const text = fmtTime(engine.position(), true);
  if (text !== shownTime) { shownTime = text; $('timeNow').textContent = text; }
  const yours = !!engine.sequence && engine.current.tag === 'response';
  if ($('turn').hidden === yours) $('turn').hidden = !yours;
}

bindLibrary();
bindPlayer();
route();
if (!$('library').hidden) home.start();
requestAnimationFrame(frame);

// handy when checking the audio from the browser console
Object.assign(window, { swaraLens: { engine, view, lens, get song() { return song; }, mod12 } });
