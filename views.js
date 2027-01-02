// PURE ONYX 1:1 — HTML view builders (pure functions over the catalog).
export function makeViews(H) {
  const { esc, idOf, list, byId, baseName, animFor, clipCount, chipLink, empty, crumb, filterInput, sceneScripts } = H;

  function charCard(ch) {
    const id = idOf(ch);
    const n = clipCount(ch);
    const badge = !ch.glb ? 'no model' : n ? `${n} clips` : 'model';
    const hay = [ch.name || id, ch.asset || '', ch.kind || ch.role || '', ch.title || ''].join(' ').toLowerCase();
    return `<a class="card" data-name="${esc(hay)}" href="#/character?id=${encodeURIComponent(id)}">
      ${ch.thumb ? `<img loading="lazy" src="${esc(ch.thumb)}" alt="">` : '<div class="ph"></div>'}
      <div class="body">
        <h3>${esc(ch.name || id)} <span class="tag${ch.glb ? '' : ' off'}">${esc(badge)}</span></h3>
        <p>${esc(ch.kind || ch.role || 'character')} · ${list(ch.scenes).length} scenes · ${list(ch.animations).length} anim</p>
      </div>
    </a>`;
  }
  function castOf(s, cat) {
    const chars = byId(cat.characters);
    return list(s.characters).map((x) => {
      const c = chars.get(idOf(x));
      return c ? c.name || c.id : idOf(x);
    });
  }
  function coverOf(s, cat) {
    const chars = byId(cat.characters);
    if (s.thumb || s.preview) return s.thumb || s.preview;
    for (const x of list(s.characters)) {
      const c = chars.get(idOf(x));
      if (c && c.thumb) return c.thumb;
    }
    return '';
  }
  function playableCast(cat, s) {
    const chars = byId(cat.characters);
    const out = [];
    for (const x of list(s.characters)) {
      const c = chars.get(idOf(x));
      if (c && c.glb && animFor(c)) out.push(c);
    }
    return out;
  }
  function sceneCard(s, cat) {
    const id = idOf(s);
    const cast = castOf(s, cat);
    const cover = coverOf(s, cat);
    const clips = playableCast(cat, s).reduce((n, c) => n + clipCount(c), 0);
    const hay = [s.name || id, s.compat || '', s.stage || '', ...cast].join(' ').toLowerCase();
    return `<a class="card" data-name="${esc(hay)}" href="#/scene?id=${encodeURIComponent(id)}">
      ${cover ? `<img loading="lazy" src="${esc(cover)}" alt="">` : '<div class="ph"></div>'}
      <div class="body">
        <h3>${esc(s.name || id)}</h3>
        <p class="cast">${cast.length ? esc(cast.join(' · ')) : 'no cast listed'}</p>
        <p>${list(s.characters).length} cast · ${clips} clips${s.stage ? ' · ' + esc(s.stage) : ''}</p>
      </div>
    </a>`;
  }

  return {
    playableCast,
    homeView(cat) {
      const chars = list(cat.characters);
      const scenes = list(cat.scenes);
      const anims = list(cat.animations);
      const pending = !chars.length && !scenes.length && !anims.length;
      const withModel = chars.filter((c) => c.glb).length;
      const withClips = chars.filter((c) => animFor(c)).length;
      const totalClips = chars.reduce((n, c) => n + clipCount(c), 0);
      const ver = cat.version ? `v${esc(cat.version)}` : 'the current build';
      return `
        <section class="hero">
          <p class="kicker">real game files · real models · real clips</p>
          <h1>PURE ONYX <span>1:1</span></h1>
          <p class="sub">A 1:1 mirror of the Pure Onyx PC game, build ${ver}: spin ${withModel} 3D character models with real game animation clips, open ${scenes.length} scenes (spin their cast and play clips) and browse ${anims.length} catalogued animation names — all pulled straight from the game files.</p>
        </section>
        <section class="stats">
          <a href="#/characters"><b>${chars.length}</b>characters</a>
          <a href="#/characters"><b>${withModel}</b>3D models</a>
          <a href="#/animations"><b>${totalClips}</b>playable clips</a>
          <a href="#/scenes"><b>${scenes.length}</b>scenes</a>
          <a href="#/animations"><b>${anims.length}</b>animation names</a>
        </section>
        <h2>Search <small>${chars.length} characters · ${scenes.length} scenes · ${withClips} with clips</small></h2>
        ${filterInput('homesearch', 'search characters and scenes…')}
        <p id="homecount" class="meta"></p>
        <div class="grid" id="homegrid">${chars.map(charCard).join('')}${scenes.map((s) => sceneCard(s, cat)).join('')}</div>
        <p id="noMatch" class="meta" hidden>no matches</p>
        ${cat.error ? empty('catalog error: ' + cat.error) : pending ? empty('Catalog pending — the dump is running. This page fills in when it lands.') : ''}`;
    },

    charactersView(cat) {
      const items = list(cat.characters);
      if (!items.length) return `<h2>Characters</h2>${empty(cat.error ? 'catalog error: ' + cat.error : 'No characters in the catalog yet.')}`;
      return `<h2>Characters <small>${items.length}</small></h2>
        ${filterInput('listfilter', 'filter characters…')}
        <div class="grid" id="listgrid">${items.map(charCard).join('')}</div>
        <p id="noMatch" class="meta" hidden>no matches</p>`;
    },

    characterView(cat, id) {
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
            ${ch.glb ? '<div class="viewer" id="viewer"></div>' : '<div class="viewer missing"><p>model not in game files</p></div>'}
            ${ch.glb ? '' : '<p class="err">model not in game files</p>'}
            <div class="vctl" id="vctl"></div>
            ${ch.glb ? `<p class="meta">${esc(baseName(ch.glb))}</p>` : ''}
          </div>
          <aside>
            <h3>Animation clips <small id="clipcount"></small></h3>
            <div class="chips" id="modelclips"><em>${ch.glb ? 'loading model…' : 'model not in game files'}</em></div>
            ${filterInput('clipfilter', 'filter clips…', true)}
            <h3>Scenes <small>${sceneItems.length}</small></h3>
            <div class="chips">${sceneItems.map((s) => chipLink('#/scene?id=', idOf(s), s.name || idOf(s))).join('') || '<em>none in catalog</em>'}</div>
            <h3>Animation names in catalog <small>${animItems.length}</small></h3>
            <div class="chips">${animItems.map((a) => chipLink('#/animation?id=', idOf(a), a.name || idOf(a))).join('') || '<em>none in catalog</em>'}</div>
          </aside>
        </div>`;
    },

    scenesView(cat) {
      const items = list(cat.scenes);
      if (!items.length) return `<h2>Scenes</h2>${empty(cat.error ? 'catalog error: ' + cat.error : 'No scenes in the catalog yet.')}`;
      const gallery = items.filter((s) => s.kind === 'gallery').length;
      const levels = items.length - gallery;
      const castCount = items.filter((s) => playableCast(cat, s).length).length;
      return `<h2>Scenes <small>${items.length}</small></h2>
        <p class="note">${gallery} gallery scenes and ${levels} game levels, from the game's own scene list. Open a scene to spin its cast and play real game clips (${castCount} scenes have a cast model you can spin).</p>
        ${filterInput('listfilter', 'filter scenes or cast names…')}
        <div class="grid" id="listgrid">${items.map((s) => sceneCard(s, cat)).join('')}</div>
        <p id="noMatch" class="meta" hidden>no matches</p>`;
    },

    sceneView(cat, id) {
      const s = byId(cat.scenes).get(id);
      if (!s) return `<h2>Scene</h2>${empty('Unknown scene: ' + id)}`;
      const chars = byId(cat.characters);
      const anims = byId(cat.animations);
      const castItems = list(s.characters).map((x) => chars.get(idOf(x)) || { id: idOf(x), name: idOf(x) });
      const animItems = list(s.animations).map((x) => anims.get(idOf(x)) || { id: idOf(x), name: idOf(x) });
      const cover = coverOf(s, cat);
      const sc = sceneScripts && sceneScripts.scenes ? sceneScripts.scenes[id] : null;
      const roles = list(sc && sc.roles);
      const steps = list(sc && sc.steps).filter((st) => list(st && st.a).some(Boolean));
      const roleItems = roles.map((x) => chars.get(idOf(x)) || { id: idOf(x), name: idOf(x) });
      const hasRoleModel = roleItems.some((c) => c && c.glb);
      const playable = playableCast(cat, s);
      const first = playable[0];
      let stage;
      if (steps.length && hasRoleModel) {
        const roleLine = roleItems.map((c) => c.name || idOf(c)).join(' + ');
        stage = `<div class="viewer" id="viewer"></div>
            <div class="vctl" id="vctl"></div>
            <p class="meta" id="scenecast">${esc(roleLine)} · real game scene clips — drag to turn</p>`;
      } else if (first) {
        stage = `<div class="viewer" id="viewer"></div>
            <div class="vctl" id="vctl"></div>
            ${playable.length > 1
              ? `<div class="chips castpick" id="castpick">${playable
                  .map((c, i) => `<button type="button" data-char="${esc(idOf(c))}" class="${i === 0 ? 'on' : ''}">${esc(c.name || idOf(c))}</button>`)
                  .join('')}</div>`
              : ''}
            <p class="meta" id="scenecast">${esc(first.name || idOf(first))} · real game clip — press play, drag to turn</p>`;
      } else {
        stage = cover ? `<img class="sceneimg" src="${esc(cover)}" alt="">` : '<div class="ph big"></div>';
      }
      const stepButtons = steps
        .map((st, i) => {
          const names = list(st.a).map((c, j) => (c ? `${roleItems[j] ? roleItems[j].name || idOf(roleItems[j]) : 'role ' + (j + 1)}: ${c}` : ''));
          const label = names.filter(Boolean).join('  ·  ') || 'no clip';
          return `<button type="button" data-step="${i}" title="${esc(label)}">Step ${i + 1} <small>${esc(list(st.a).filter(Boolean).join(' + ') || '—')}</small></button>`;
        })
        .join('');
      const clipsBox = steps.length && hasRoleModel
        ? `<div class="chips" id="modelclips">${stepButtons}</div>
           <p class="note">${steps.length} real scene steps from the game script — press play and the cast plays each step in sync, or pick a step.</p>`
        : `<div class="chips" id="modelclips"><em>${first ? 'loading model…' : 'no playable clip for this cast'}</em></div>`;
      return `${crumb('#/scenes', 'Scenes')}
        <h2>${esc(s.name || id)} <small>${esc(s.kind || '')}</small></h2>
        <div class="detail">
          <div class="stage">
            ${stage}
            ${s.compat ? `<p class="meta">${esc(s.compat)}</p>` : ''}
            ${s.kind === 'level' ? '<p class="meta">Game level (map) from the game build scene list — the game files list no cast for it.</p>' : ''}
          </div>
          <aside>
            <h3>Cast <small>${roleItems.length || castItems.length}</small></h3>
            <div class="chips">${(roleItems.length ? roleItems : castItems).map((c) => chipLink('#/character?id=', idOf(c), c.name || idOf(c))).join('') || '<em>no cast in game files</em>'}</div>
            <h3>Scene steps <small id="clipcount">${steps.length || ''}</small></h3>
            ${clipsBox}
            <h3>Animation names <small>${animItems.length}</small></h3>
            <div class="chips">${animItems.map((a) => chipLink('#/animations?id=', idOf(a), a.name || idOf(a))).join('') || '<em>none in catalog</em>'}</div>
          </aside>
        </div>`;
    },

    animationsView(cat) {
      const items = list(cat.animations);
      if (!items.length) return `<h2>Animations</h2>${empty(cat.error ? 'catalog error: ' + cat.error : 'No animations in the catalog yet.')}`;
      const chars = list(cat.characters);
      const withClips = chars.map((ch) => ({ ch, e: animFor(ch) })).filter((x) => x.e);
      const noClips = chars.filter((ch) => !animFor(ch)).map((ch) => ch.name || ch.id);
      const totalClips = withClips.reduce((n, x) => n + list(x.e.clips).length, 0);
      const byChar = byId(cat.characters);
      return `<h2>Animations <small>${items.length} names</small></h2>
        <p class="note">Only real clips that play in the model viewer are listed per character. Some characters have no animation clips in the build: ${noClips.length} of ${chars.length} (${esc(noClips.join(', '))}).</p>
        <h3>Playable animation clips by character <small>${totalClips} clips · ${withClips.length} characters</small></h3>
        <div class="clipgroups">${withClips
          .map(({ ch, e }) => {
            const id = idOf(ch);
            return `<div class="clipgroup">
              <a class="chip cname" href="#/character?id=${encodeURIComponent(id)}">${esc(ch.name || id)}</a>
              <div class="chips">${list(e.clips)
                .map((c) => `<a class="chip clip" href="#/character?id=${encodeURIComponent(id)}&clip=${encodeURIComponent(c.name)}">${esc(c.name)}${c.dur ? ` <small>${Number(c.dur).toFixed(1)}s</small>` : ''}</a>`)
                .join('')}</div>
            </div>`;
          })
          .join('') || '<p class="meta">no playable clips yet</p>'}</div>
        <h3>Animation names in the game catalog <small>${items.length} — names only, not all playable</small></h3>
        ${filterInput('listfilter', 'filter animation names…')}
        <div class="grid" id="listgrid">${items
          .map((a) => {
            const id = idOf(a);
            const ch = byChar.get(idOf(a.character));
            const hay = [a.name || id, ch?.name || a.character || ''].join(' ').toLowerCase();
            return `<a class="card slim" data-name="${esc(hay)}" href="#/animation?id=${encodeURIComponent(id)}">
              <div class="body">
                <h3>${esc(a.name || id)}</h3>
                <p>${esc(ch?.name || a.character || 'unassigned')}${a.duration ? ' · ' + Number(a.duration).toFixed(2) + 's' : ''}</p>
              </div>
            </a>`;
          })
          .join('')}</div>
        <p id="noMatch" class="meta" hidden>no matches</p>`;
    },

    playableClipFor(cat, a) {
      const ch = byId(cat.characters).get(idOf(a.character));
      const e = animFor(ch);
      const wanted = String(a.clip || a.name || a.id);
      const match = e && list(e.clips).find((c) => c.name === wanted || c.name.toLowerCase() === wanted.toLowerCase());
      return { ch, e, match: match || null };
    },

    animationView(cat, id) {
      const a = byId(cat.animations).get(id);
      if (!a) return `<h2>Animation</h2>${empty('Unknown animation: ' + id)}`;
      const chars = byId(cat.characters);
      const scenes = byId(cat.scenes);
      const { ch, match } = this.playableClipFor(cat, a);
      const sceneItems = list(a.scenes).map((x) => scenes.get(idOf(x)) || { id: idOf(x), name: idOf(x) });
      return `${crumb('#/animations', 'Animations')}
        <h2>${esc(a.name || id)} <small>${esc(ch?.name || a.character || '')}</small></h2>
        ${match && ch?.glb
          ? `<div class="detail">
              <div class="stage">
                <div class="viewer" id="viewer"></div>
                <div class="vctl" id="vctl"></div>
              </div>
              <aside>
                <h3>Clip <small>${esc(match.name)}</small></h3>
                <div class="chips" id="modelclips"><em>loading model…</em></div>
                <h3>Character</h3>
                <div class="chips">${chipLink('#/character?id=', idOf(ch), ch.name || idOf(ch))}</div>
                <h3>Scenes <small>${sceneItems.length}</small></h3>
                <div class="chips">${sceneItems.map((s) => chipLink('#/scene?id=', idOf(s), s.name || idOf(s))).join('') || '<em>none in catalog</em>'}</div>
              </aside>
            </div>`
          : `<div class="prose"><p class="note">This catalog animation name has no playable clip in the build. Only clips listed on the <a href="#/animations">Animations</a> page play in the viewer.</p>
              <h3>Character</h3>
              <div class="chips">${ch ? chipLink('#/character?id=', idOf(ch), ch.name || idOf(ch)) : '<em>none</em>'}</div>
              <h3>Scenes <small>${sceneItems.length}</small></h3>
              <div class="chips">${sceneItems.map((s) => chipLink('#/scene?id=', idOf(s), s.name || idOf(s))).join('') || '<em>none in catalog</em>'}</div>
            </div>`}`;
    },

    aboutView(cat) {
      return `<h2>About</h2>
        <div class="prose">
          <p><b>1:1</b> means the site mirrors the game's own files: real models, real textures, real animation clips with the game's timing, real cast per scene.</p>
          <p>Source: Pure Onyx PC build${cat.version ? ` v${esc(cat.version)}` : ''}${cat.source_zip ? ` (${esc(cat.source_zip)})` : ''}.</p>
          <p>Dump: AssetStudioModCLI v0.20.0 — textures, sprites, audio, text, Animator FBX, split-object models — catalogued in <code>data/catalog.json</code>.</p>
          <p>Animation clips: real <code>AnimationClip</code> assets dumped from the game bundles, retargeted bone-for-bone onto the model rigs and served as compact sidecars in <code>assets/anim/*.json</code>. A character page loads only its own GLB when it opens.</p>
          <p>Models: duplicate mesh copies removed, Draco compressed, textures at 1024 px WebP. Censor, outline and debug helper meshes that the game uses for its own rendering are hidden in the viewer; untextured parts get a neutral colour.</p>
          ${cat.coverage ? `<pre>${esc(typeof cat.coverage === 'string' ? cat.coverage : JSON.stringify(cat.coverage, null, 2))}</pre>` : ''}
        </div>`;
    },
  };
}
