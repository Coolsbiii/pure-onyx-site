// PURE ONYX 1:1 — static SPA over data/catalog.json
const appEl = document.getElementById('app');
const footEl = document.getElementById('foot');

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const idOf = (x) => (typeof x === 'string' ? x : (x && x.id) || '');
const list = (x) => (Array.isArray(x) ? x : []);
const byId = (arr) => new Map(list(arr).map((x) => [idOf(x), x]));

let cat = { characters: [], scenes: [], animations: [] };
let animIndex = { glbs: {} };
let viewer = null;
let api = null;

const glbStem = (glb) => String(glb || '').split('/').pop().replace(/\.glb$/i, '');
const animFor = (ch) => {
  if (!ch || !ch.glb) return null;
  const e = animIndex && animIndex.glbs ? animIndex.glbs[glbStem(ch.glb)] : null;
  return e && list(e.clips).length ? e : null;
};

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
}

function route() {
  const raw = (location.hash || '#/').replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  return { path: path.replace(/\/+$/, ''), id: new URLSearchParams(query).get('id') || '' };
}

const empty = (msg) => `<div class="empty"><p>${esc(msg)}</p></div>`;
const crumb = (href, label) => `<p class="crumb"><a href="${href}">← ${esc(label)}</a></p>`;
const chipLink = (href, id, label) =>
  `<a class="chip" href="${href}${encodeURIComponent(id)}">${esc(label)}</a>`;

// Inline styles for the filter inputs (style.css is owned elsewhere).
const FILTER_STYLE =
  'width:100%;margin:0 0 .8rem;padding:.45rem .7rem;background:#1b1b23;color:#e8e6e1;border:1px solid #26262f;border-radius:8px;font:inherit;font-size:.88rem';
const filterInput = (id, placeholder, hidden = false) =>
  `<input id="${id}" class="filter" type="search" placeholder="${esc(placeholder)}" autocomplete="off"${hidden ? ' hidden' : ''} style="${FILTER_STYLE}">`;
const catalogErrorText = () => (cat.error ? 'catalog error: ' + cat.error : null);

function homeView() {
  const chars = list(cat.characters);
  const scenes = list(cat.scenes);
  const anims = list(cat.animations);
  const pending = !chars.length && !scenes.length && !anims.length;
  return `
    <section class="hero">
      <p class="kicker">every scene · every character · every model · every animation</p>
      <h1>PURE ONYX <span>1:1</span></h1>
      <p class="sub">The game turned inside out. Straight from the game files${cat.version ? ` — v${esc(cat.version)}` : ''}.</p>
    </section>
    <section class="stats">
      <a href="#/characters"><b>${chars.length}</b>characters</a>
      <a href="#/scenes"><b>${scenes.length}</b>scenes</a>
      <a href="#/animations"><b>${anims.length}</b>animations</a>
    </section>
    ${cat.error ? empty('catalog error: ' + cat.error) : pending ? empty('Catalog pending — the dump is running. This page fills in when it lands.') : ''}`;
}

function charactersView() {
  const items = list(cat.characters);
  if (!items.length) return `<h2>Characters</h2>${empty(catalogErrorText() || 'No characters in the catalog yet.')}`;
  return `<h2>Characters <small>${items.length}</small></h2>
    ${filterInput('listfilter', 'filter characters…')}
    <div class="grid" id="listgrid">${items
      .map((ch) => {
        const id = idOf(ch);
        const hay = [ch.name || id, ch.kind || ch.role || ''].join(' ').toLowerCase();
        return `<a class="card" data-name="${esc(hay)}" href="#/character?id=${encodeURIComponent(id)}">
          ${ch.thumb ? `<img loading="lazy" src="${esc(ch.thumb)}" alt="">` : '<div class="ph"></div>'}
          <div class="body">
            <h3>${esc(ch.name || id)}</h3>
            <p>${esc(ch.kind || ch.role || 'character')} · ${list(ch.animations).length} anim · ${list(ch.scenes).length} scenes</p>
          </div>
        </a>`;
      })
      .join('')}</div>
    <p id="noMatch" class="meta" hidden>no matches</p>`;
}

function characterView(id) {
  const ch = byId(cat.characters).get(id);
  if (!ch) return `<h2>Character</h2>${empty('Unknown character: ' + id)}`;
  const anims = byId(cat.animations);
  const scenes = byId(cat.scenes);
  const animItems = list(ch.animations).map((x) => anims.get(idOf(x)) || { id: idOf(x), name: idOf(x) });
  const sceneItems = list(ch.scenes).map((x) => scenes.get(idOf(x)) || { id: idOf(x), name: idOf(x) });
  return `${crumb('#/characters', 'Characters')}
    <h2>${esc(ch.name || id)} <small>${esc(ch.kind || ch.role || '')}</small></h2>
    <div class="detail">
      <div class="stage">
        <div class="viewer" id="viewer"></div>
        ${ch.glb ? '' : '<p class="err">model not in game files</p>'}
        <div class="vctl" id="vctl"></div>
      </div>
      <aside>
        <h3>Animation clips <small id="clipcount"></small></h3>
        <div class="chips" id="modelclips"><em>${ch.glb ? 'loading model…' : 'model not in game files'}</em></div>
        ${filterInput('clipfilter', 'filter clips…', true)}
        <h3>Animations <small>${animItems.length}</small></h3>
        <div class="chips">${animItems.map((a) => chipLink('#/animation?id=', idOf(a), a.name || idOf(a))).join('') || '<em>none in catalog</em>'}</div>
        <h3>Scenes <small>${sceneItems.length}</small></h3>
        <div class="chips">${sceneItems.map((s) => chipLink('#/scene?id=', idOf(s), s.name || idOf(s))).join('') || '<em>none in catalog</em>'}</div>
      </aside>
    </div>`;
}

function scenesView() {
  const items = list(cat.scenes);
  if (!items.length) return `<h2>Scenes</h2>${empty(catalogErrorText() || 'No scenes in the catalog yet.')}`;
  return `<h2>Scenes <small>${items.length}</small></h2>
    <div class="grid">${items
      .map((s) => {
        const id = idOf(s);
        return `<a class="card" href="#/scene?id=${encodeURIComponent(id)}">
          ${s.thumb ? `<img loading="lazy" src="${esc(s.thumb)}" alt="">` : '<div class="ph"></div>'}
          <div class="body">
            <h3>${esc(s.name || id)}</h3>
            <p>${list(s.characters).length} cast · ${list(s.animations).length} anim${s.stage ? ' · ' + esc(s.stage) : ''}</p>
          </div>
        </a>`;
      })
      .join('')}</div>`;
}

function sceneView(id) {
  const s = byId(cat.scenes).get(id);
  if (!s) return `<h2>Scene</h2>${empty('Unknown scene: ' + id)}`;
  const chars = byId(cat.characters);
  const anims = byId(cat.animations);
  const castItems = list(s.characters).map((x) => chars.get(idOf(x)) || { id: idOf(x), name: idOf(x) });
  const animItems = list(s.animations).map((x) => anims.get(idOf(x)) || { id: idOf(x), name: idOf(x) });
  return `${crumb('#/scenes', 'Scenes')}
    <h2>${esc(s.name || id)}</h2>
    <div class="detail">
      <div class="stage">
        ${s.preview ? `<img class="sceneimg" src="${esc(s.preview)}" alt="">` : '<div class="ph big"></div>'}
        ${s.stage ? `<p class="meta">stage: ${esc(s.stage)}</p>` : ''}
      </div>
      <aside>
        <h3>Cast <small>${castItems.length}</small></h3>
        <div class="chips">${castItems.map((c) => chipLink('#/character?id=', idOf(c), c.name || idOf(c))).join('') || '<em>none in catalog</em>'}</div>
        <h3>Animations <small>${animItems.length}</small></h3>
        <div class="chips">${animItems.map((a) => chipLink('#/animation?id=', idOf(a), a.name || idOf(a))).join('') || '<em>none in catalog</em>'}</div>
      </aside>
    </div>`;
}

function animationsView() {
  const items = list(cat.animations);
  if (!items.length) return `<h2>Animations</h2>${empty(catalogErrorText() || 'No animations in the catalog yet.')}`;
  const chars = byId(cat.characters);
  return `<h2>Animations <small>${items.length}</small></h2>
    ${filterInput('listfilter', 'filter animations…')}
    <div class="grid" id="listgrid">${items
      .map((a) => {
        const id = idOf(a);
        const ch = chars.get(idOf(a.character));
        const hay = [a.name || id, ch?.name || a.character || ''].join(' ').toLowerCase();
        return `<a class="card" data-name="${esc(hay)}" href="#/animation?id=${encodeURIComponent(id)}">
          <div class="ph"></div>
          <div class="body">
            <h3>${esc(a.name || id)}</h3>
            <p>${esc(ch?.name || a.character || '')}${a.duration ? ' · ' + Number(a.duration).toFixed(2) + 's' : ''}</p>
          </div>
        </a>`;
      })
      .join('')}</div>
    <p id="noMatch" class="meta" hidden>no matches</p>`;
}

function animationView(id) {
  const a = byId(cat.animations).get(id);
  if (!a) return `<h2>Animation</h2>${empty('Unknown animation: ' + id)}`;
  const chars = byId(cat.characters);
  const scenes = byId(cat.scenes);
  const ch = chars.get(idOf(a.character));
  const sceneItems = list(a.scenes).map((x) => scenes.get(idOf(x)) || { id: idOf(x), name: idOf(x) });
  return `${crumb('#/animations', 'Animations')}
    <h2>${esc(a.name || id)} <small>${esc(ch?.name || a.character || '')}</small></h2>
    <div class="detail">
      <div class="stage">
        <div class="viewer" id="viewer"></div>
        <div class="vctl" id="vctl"></div>
      </div>
      <aside>
        <h3>Clip <small>${esc(a.clip || a.name || id)}</small></h3>
        <div class="chips" id="modelclips"><em>loading model…</em></div>
        <h3>Character</h3>
        <div class="chips">${ch ? chipLink('#/character?id=', idOf(ch), ch.name || idOf(ch)) : '<em>none</em>'}</div>
        <h3>Scenes <small>${sceneItems.length}</small></h3>
        <div class="chips">${sceneItems.map((s) => chipLink('#/scene?id=', idOf(s), s.name || idOf(s))).join('') || '<em>none in catalog</em>'}</div>
      </aside>
    </div>`;
}

function aboutView() {
  return `<h2>About</h2>
    <div class="prose">
      <p><b>1:1</b> means the site mirrors the game's own files: real models, real textures, real animation clips with the game's timing, real cast per scene.</p>
      <p>Source: Pure Onyx PC build${cat.version ? ` v${esc(cat.version)}` : ''}${cat.source_zip ? ` (${esc(cat.source_zip)})` : ''}.</p>
      <p>Dump: AssetStudioModCLI v0.20.0 — textures, sprites, audio, text, Animator FBX, split-object models — catalogued in <code>data/catalog.json</code>.</p>
      <p>Animation clips: real <code>AnimationClip</code> assets dumped from the game bundles, retargeted bone-for-bone onto the model rigs and served as compact sidecars in <code>assets/anim/*.json</code>.</p>
      ${cat.coverage ? `<pre>${esc(typeof cat.coverage === 'string' ? cat.coverage : JSON.stringify(cat.coverage, null, 2))}</pre>` : ''}
    </div>`;
}

function buildTransport() {
  const ctl = document.getElementById('vctl');
  if (!ctl) return;
  ctl.innerHTML = `<button id="pp" type="button">play</button>
    <input id="seek" type="range" min="0" max="1" step="0.001" value="0">
    <span id="tm">0.00s</span>
    <select id="spd"><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option></select>`;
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
  buildTransport();
  const holder = document.getElementById('viewer');
  if (!holder || !url) return;
  let mod;
  try {
    mod = await import('./viewer.js');
  } catch (e) {
    holder.innerHTML = `<p class="err">viewer failed: ${esc(e.message || e)}</p>`;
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
      if (holder.dataset.error) {
        const box = document.getElementById('modelclips');
        if (box) box.innerHTML = '<em>model failed to load</em>';
      } else {
        fillModelClips(a.clipInfo, a.currentClip || clip);
      }
      const pp = document.getElementById('pp');
      if (pp) pp.textContent = a.playing ? 'pause' : 'play';
    },
    onTick: tick,
  });
}

function wireListFilter() {
  const input = document.getElementById('listfilter');
  const grid = document.getElementById('listgrid');
  if (!input || !grid) return;
  const cards = [...grid.querySelectorAll('.card')];
  const noMatch = document.getElementById('noMatch');
  input.oninput = () => {
    const q = input.value.trim().toLowerCase();
    let shown = 0;
    for (const c of cards) {
      const hit = !q || (c.dataset.name || '').includes(q);
      // style.display, not hidden: .card sets display:flex which beats [hidden].
      c.style.display = hit ? '' : 'none';
      if (hit) shown += 1;
    }
    if (noMatch) noMatch.hidden = shown > 0;
  };
}

function mountFromRoute(rt) {
  wireListFilter();
  if (rt.path === 'character') {
    const ch = byId(cat.characters).get(rt.id);
    if (ch && ch.glb) {
      const an = animFor(ch);
      mountPlayer(ch.glb, an ? an.file : null, null);
    }
  } else if (rt.path === 'animation') {
    const a = byId(cat.animations).get(rt.id);
    if (!a) return;
    const ch = byId(cat.characters).get(idOf(a.character));
    const url = a.glb || (ch && ch.glb) || null;
    if (url) {
      const an = animFor(ch);
      mountPlayer(url, an ? an.file : null, a.clip || a.name || null);
    }
  }
}

function renderFoot() {
  if (!footEl) return;
  const n = `${list(cat.characters).length} characters · ${list(cat.scenes).length} scenes · ${list(cat.animations).length} animations`;
  footEl.textContent = cat.version
    ? `Pure Onyx v${cat.version} · ${n}${cat.generated ? ` · catalog built ${cat.generated}` : ''}`
    : 'catalog pending';
}

function render() {
  const rt = route();
  let html;
  switch (rt.path) {
    case '':
      html = homeView();
      break;
    case 'characters':
      html = charactersView();
      break;
    case 'character':
      html = characterView(rt.id);
      break;
    case 'scenes':
      html = scenesView();
      break;
    case 'scene':
      html = sceneView(rt.id);
      break;
    case 'animations':
      html = animationsView();
      break;
    case 'animation':
      html = animationView(rt.id);
      break;
    case 'about':
      html = aboutView();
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
