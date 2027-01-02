// PURE ONYX 1:1 — static SPA over data/catalog.json
import { makeViews } from './views.js?v=191';

const appEl = document.getElementById('app');
const footEl = document.getElementById('foot');

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const idOf = (x) => (typeof x === 'string' ? x : (x && x.id) || '');
const list = (x) => (Array.isArray(x) ? x : []);
const byId = (arr) => new Map(list(arr).map((x) => [idOf(x), x]));
const baseName = (p) => String(p || '').split('/').pop();

let cat = { characters: [], scenes: [], animations: [] };
let animIndex = { glbs: {} };
let sceneScripts = { scenes: {} };
let viewer = null;
let api = null;

const glbStem = (glb) => String(glb || '').split('/').pop().replace(/\.glb$/i, '');
const animFor = (ch) => {
  if (!ch || !ch.glb) return null;
  const e = animIndex && animIndex.glbs ? animIndex.glbs[glbStem(ch.glb)] : null;
  return e && list(e.clips).length ? e : null;
};
const clipCount = (ch) => {
  const e = animFor(ch);
  return e ? list(e.clips).length : 0;
};
const empty = (msg) => `<div class="empty"><p>${esc(msg)}</p></div>`;
const crumb = (href, label) => `<p class="crumb"><a href="${href}">← ${esc(label)}</a></p>`;
const chipLink = (href, id, label, extra = '') =>
  `<a class="chip" href="${href}${encodeURIComponent(id)}${extra}">${esc(label)}</a>`;
const filterInput = (id, placeholder, hidden = false) =>
  `<input id="${id}" class="filter" type="search" placeholder="${esc(placeholder)}" autocomplete="off"${hidden ? ' hidden' : ''}>`;

const V = makeViews({ esc, idOf, list, byId, baseName, animFor, clipCount, chipLink, empty, crumb, filterInput, sceneScripts });

// The catalog and clip index load once; a GLB is fetched only when a character page opens.
async function load() {
  try {
    const res = await fetch('data/catalog.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('catalog ' + res.status);
    cat = await res.json();
  } catch (e) {
    cat = { error: String(e.message || e), characters: [], scenes: [], animations: [] };
  }
  try {
    const r = await fetch('assets/anim/index.json', { cache: 'no-store' });
    if (r.ok) animIndex = await r.json();
  } catch (e) {
    animIndex = { glbs: {} };
  }
  try {
    const r = await fetch('data/scenes.json', { cache: 'no-store' });
    if (r.ok) {
      // keep the same object: makeViews() captured it at startup
      const d = await r.json();
      sceneScripts.scenes = d.scenes || {};
    }
  } catch (e) {
    sceneScripts = { scenes: {} };
  }
}

function route() {
  const raw = (location.hash || '#/').replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const q = new URLSearchParams(query);
  return { path: path.replace(/\/+$/, ''), id: q.get('id') || '', clip: q.get('clip') || '' };
}

function buildTransport(hasModel, isScene = false) {
  const ctl = document.getElementById('vctl');
  if (!ctl) return;
  if (!hasModel) { ctl.innerHTML = ''; return; }
  ctl.innerHTML = `<button id="pp" type="button">play</button>
    ${isScene ? '<button id="stepPrev" type="button" title="previous step">◀ step</button><button id="stepNext" type="button" title="next step">step ▶</button>' : ''}
    <input id="seek" type="range" min="0" max="1" step="0.001" value="0" aria-label="seek">
    <span id="tm">0.00s</span>
    <select id="spd" aria-label="speed"><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option></select>`;
  ctl.querySelector('#pp').onclick = (ev) => {
    if (!api) return;
    api.toggle();
    ev.currentTarget.textContent = api.playing ? 'pause' : 'play';
  };
  ctl.querySelector('#seek').oninput = (ev) => {
    if (api) api.seek(Number(ev.target.value) * api.duration);
  };
  ctl.querySelector('#spd').onchange = (ev) => {
    if (api) api.setSpeed(Number(ev.target.value));
  };
}

function tick(t, d) {
  const seek = document.getElementById('seek');
  const tm = document.getElementById('tm');
  if (!seek || !tm) return;
  if (document.activeElement !== seek) seek.value = d ? String(t / d) : '0';
  tm.textContent = t.toFixed(2) + 's';
}

function fillModelClips(infos, clip) {
  const box = document.getElementById('modelclips');
  const count = document.getElementById('clipcount');
  const filter = document.getElementById('clipfilter');
  const names = list(infos).map((x) => (typeof x === 'string' ? { name: x } : x));
  if (count) count.textContent = names.length ? String(names.length) : '';
  if (filter) {
    filter.hidden = names.length <= 12;
    if (filter.hidden) filter.value = '';
  }
  if (!box) return;
  if (!names.length) {
    box.innerHTML = '<em>No animation clips in the game files for this character.</em>';
    return;
  }
  box.innerHTML = names
    .map((n) => `<button type="button" data-clip="${esc(n.name)}" title="${n.dur ? Number(n.dur).toFixed(2) + 's' : ''}${n.loop ? ' · loop' : ''}" class="${n.name === clip ? 'on' : ''}">${esc(n.name)}${n.dur ? ` <small>${Number(n.dur).toFixed(1)}s</small>` : ''}</button>`)
    .join('');
  box.querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      if (!api) return;
      api.play(b.dataset.clip);
      box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      const pp = document.getElementById('pp');
      if (pp) pp.textContent = api.playing ? 'pause' : 'play';
    };
  });
  if (filter) {
    filter.oninput = () => {
      const q = filter.value.trim().toLowerCase();
      box.querySelectorAll('button').forEach((b) => {
        b.style.display = !q || b.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    };
  }
}

async function mountPlayer(url, animFile, clip) {
  buildTransport(true);
  const holder = document.getElementById('viewer');
  if (!holder || !url) return;
  let mod;
  try {
    mod = await import('./viewer.js?v=1007');
  } catch (e) {
    holder.innerHTML = `<p class="err">viewer failed to load: ${esc(e.message || e)}</p>`;
    return;
  }
  if (viewer) {
    viewer.dispose();
    viewer = null;
  }
  api = null;
  viewer = mod.mountViewer(holder, {
    url,
    animFile,
    clip,
    onReady: (a) => {
      api = a;
      const box = document.getElementById('modelclips');
      if (holder.dataset.error) {
        if (box) box.innerHTML = `<em>model failed to load: ${esc(baseName(url))}</em>`;
        const pp = document.getElementById('pp');
        if (pp) pp.disabled = true;
      } else if (holder.dataset.animError) {
        if (box) box.innerHTML = `<em>clips failed to load: ${esc(holder.dataset.animError)}</em>`;
      } else {
        fillModelClips(a.clipInfo, a.currentClip || clip);
        const pp = document.getElementById('pp');
        if (pp) pp.textContent = a.playing ? 'pause' : 'play';
      }
    },
    onTick: tick,
  });
}

function wireFilter(inputId, gridId, countId) {
  const input = document.getElementById(inputId);
  const grid = document.getElementById(gridId);
  if (!input || !grid) return;
  const cards = [...grid.querySelectorAll('.card')];
  const noMatch = document.getElementById('noMatch');
  const count = countId ? document.getElementById(countId) : null;
  const total = cards.length;
  const run = () => {
    const q = input.value.trim().toLowerCase();
    let shown = 0;
    for (const c of cards) {
      const hit = !q || (c.dataset.name || '').includes(q);
      // style.display, not hidden: .card sets display:flex which beats [hidden].
      c.style.display = hit ? '' : 'none';
      if (hit) shown += 1;
    }
    if (noMatch) noMatch.hidden = shown > 0;
    if (count) count.textContent = q ? `${shown} of ${total} shown` : `${total} items`;
  };
  input.oninput = run;
  run();
}

function wireCastPick(cast) {
  const box = document.getElementById('castpick');
  if (!box) return;
  box.querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      const ch = cast.find((c) => idOf(c) === b.dataset.char);
      if (!ch) return;
      box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      const mc = document.getElementById('modelclips');
      if (mc) mc.innerHTML = '<em>loading model…</em>';
      const note = document.getElementById('scenecast');
      if (note) note.textContent = (ch.name || ch.id) + ' · real game clip — press play, drag to turn';
      mountPlayer(ch.glb, animFor(ch).file, null);
    };
  });
}

function wireStepButtons(a) {
  const box = document.getElementById('modelclips');
  if (!box || box.dataset.wired) return;
  box.querySelectorAll('button[data-step]').forEach((b) => {
    b.onclick = () => {
      if (!api) return;
      api.playStep(Number(b.dataset.step));
      markStep(b.dataset.step);
      const pp = document.getElementById('pp');
      if (pp) pp.textContent = api.playing ? 'pause' : 'play';
    };
  });
  box.dataset.wired = '1';
}

function markStep(i) {
  const box = document.getElementById('modelclips');
  if (!box) return;
  box.querySelectorAll('button[data-step]').forEach((b) => b.classList.toggle('on', b.dataset.step === String(i)));
  const note = document.getElementById('scenecast');
  if (note) note.textContent = 'Step ' + (Number(i) + 1) + ' of ' + box.querySelectorAll('button[data-step]').length + ' · real game scene clips — drag to turn';
}

async function mountSceneRoute(s, sc) {
  buildTransport(true, true);
  const holder = document.getElementById('viewer');
  if (!holder) return;
  const chars = byId(cat.characters);
  // drop steps that name no playable clip for any role (end/blank markers)
  const steps = list(sc.steps).filter((st) => list(st && st.a).some(Boolean));
  const actors = list(sc.roles).map((cid) => {
    const c = chars.get(idOf(cid));
    return { glb: c && c.glb ? c.glb : null, name: (c && (c.name || idOf(c))) || idOf(cid) };
  });
  let mod;
  try {
    mod = await import('./viewer.js?v=1007');
  } catch (e) {
    holder.innerHTML = `<p class="err">viewer failed to load: ${esc(e.message || e)}</p>`;
    return;
  }
  if (viewer) {
    viewer.dispose();
    viewer = null;
  }
  api = null;
  viewer = mod.mountScene(holder, {
    actors,
    clipsFile: 'assets/anim/scenes/' + encodeURIComponent(idOf(s)) + '.json',
    steps,
    onReady: (a) => {
      api = a;
      const pp = document.getElementById('pp');
      if (holder.dataset.error) {
        const box = document.getElementById('modelclips');
        if (box) box.innerHTML = `<em>scene failed to load: ${esc(holder.dataset.error)}</em>`;
        if (pp) pp.disabled = true;
        return;
      }
      if (!a.clips || !a.clips.length) {
        const box = document.getElementById('modelclips');
        if (box) box.innerHTML = '<em>No playable clip in the game files for this scene.</em>';
      } else {
        wireStepButtons(a);
        markStep(Math.max(0, a.step));
      }
      if (pp) pp.textContent = a.playing ? 'pause' : 'play';
      const prevB = document.getElementById('stepPrev');
      const nextB = document.getElementById('stepNext');
      if (prevB) prevB.onclick = () => { if (!api) return; api.prev(); markStep(api.step); };
      if (nextB) nextB.onclick = () => { if (!api) return; api.next(); markStep(api.step); };
    },
    onTick: tick,
  });
}

function mountFromRoute(rt) {
  if (rt.path === '' || rt.path === 'home') wireFilter('homesearch', 'homegrid', 'homecount');
  else if (rt.path === 'characters' || rt.path === 'scenes' || rt.path === 'animations') wireFilter('listfilter', 'listgrid');
  if (rt.path === 'character') {
    const ch = byId(cat.characters).get(rt.id);
    if (!ch || !ch.glb) return;
    const an = animFor(ch);
    mountPlayer(ch.glb, an ? an.file : null, rt.clip || null);
  } else if (rt.path === 'scene') {
    const s = byId(cat.scenes).get(rt.id);
    if (!s) return;
    const sc = sceneScripts.scenes ? sceneScripts.scenes[idOf(s)] : null;
    if (sc && list(sc.steps).length) { mountSceneRoute(s, sc); return; }
    const cast = V.playableCast(cat, s);
    if (!cast.length) return;
    const ch = cast[0];
    mountPlayer(ch.glb, animFor(ch).file, null);
    wireCastPick(cast);
  } else if (rt.path === 'animation') {
    const a = byId(cat.animations).get(rt.id);
    if (!a) return;
    const { ch, e, match } = V.playableClipFor(cat, a);
    if (match && ch.glb) mountPlayer(ch.glb, e.file, match.name);
  }
}

function renderFoot() {
  if (!footEl) return;
  const chars = list(cat.characters);
  const withModel = chars.filter((c) => c.glb).length;
  const n = `${chars.length} characters (${withModel} with 3D models) · ${list(cat.scenes).length} scenes · ${list(cat.animations).length} animation names`;
  footEl.textContent = cat.version
    ? `Pure Onyx v${cat.version} · ${n}${cat.generated ? ` · catalog built ${cat.generated}` : ''}`
    : 'catalog pending';
}

function render() {
  const rt = route();
  let html;
  switch (rt.path) {
    case '':
    case 'home':
      html = V.homeView(cat);
      break;
    case 'characters':
      html = V.charactersView(cat);
      break;
    case 'character':
      html = V.characterView(cat, rt.id);
      break;
    case 'scenes':
      html = V.scenesView(cat);
      break;
    case 'scene':
      html = V.sceneView(cat, rt.id);
      break;
    case 'animations':
      html = V.animationsView(cat);
      break;
    case 'animation':
      html = V.animationView(cat, rt.id);
      break;
    case 'about':
      html = V.aboutView(cat);
      break;
    default:
      html = `<h2>404</h2>${empty('No such page: ' + rt.path)}`;
  }
  if (viewer) {
    viewer.dispose();
    viewer = null;
    api = null;
  }
  appEl.innerHTML = html;
  renderFoot();
  mountFromRoute(rt);
}

window.addEventListener('hashchange', render);
load().then(render);
