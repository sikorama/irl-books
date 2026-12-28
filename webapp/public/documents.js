(() => {
  const grid = document.getElementById('grid');
  const empty = document.getElementById('empty');
  const status = document.getElementById('status');
  const searchInput = document.getElementById('search');
  const formatSelect = document.getElementById('format-filter');
  const genreSelect = document.getElementById('genre-filter');
  const seriesSelect = document.getElementById('series-filter');
  const sortSelect = document.getElementById('sort-select');
  const flagInputs = [...document.querySelectorAll('.flag-filters input[data-flag]')];
  const inTextToggle = document.getElementById('in-text');
  const indexBar = document.getElementById('index-bar');
  const scanBar = document.getElementById('scan-bar');
  const indexSummary = document.getElementById('index-summary');
  const indexProgress = document.getElementById('index-progress');
  const indexStartBtn = document.getElementById('index-start-btn');
  const indexCancelBtn = document.getElementById('index-cancel-btn');
  const indexLogWrap = document.getElementById('index-log-wrap');
  const indexLog = document.getElementById('index-log');
  const scanSummary = document.getElementById('scan-summary');
  const scanProgress = document.getElementById('scan-progress');
  const scanStartBtn = document.getElementById('scan-start-btn');
  const scanCancelBtn = document.getElementById('scan-cancel-btn');
  const scanLogWrap = document.getElementById('scan-log-wrap');
  const scanLog = document.getElementById('scan-log');

  const depositBtn = document.getElementById('deposit-btn');
  const depositInput = document.getElementById('deposit-input');
  const depositBar = document.getElementById('deposit-bar');
  const depositSummary = document.getElementById('deposit-summary');
  const depositProgress = document.getElementById('deposit-progress');
  const depositList = document.getElementById('deposit-list');
  const dropZone = document.getElementById('drop-zone');

  const detailOverlay = document.getElementById('detail-overlay');
  const detailContent = document.getElementById('detail-content');
  const quickGenreOverlay = document.getElementById('quick-genre-overlay');
  const quickGenreTitle = document.getElementById('quick-genre-title');
  const quickGenreSelect = document.getElementById('quick-genre-select');
  const quickGenreStatus = document.getElementById('quick-genre-status');

  const selectionBar = document.getElementById('selection-bar');
  const selectionCount = document.getElementById('selection-count');
  const selectAllCheckbox = document.getElementById('select-all');
  const selectToggleBtn = document.getElementById('select-toggle-btn');
  const cancelSelectBtn = document.getElementById('cancel-select-btn');
  const genreTargetSelect = document.getElementById('genre-target');
  const genreBtn = document.getElementById('genre-btn');

  let currentDocs = [];
  let genreCatalog = [];
  let quickGenreDocId = null;
  let selectMode = false;
  let debounceTimer = null;
  let depositMaxBytes = Infinity;
  const selectedIds = new Set();

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function formatSize(bytes) {
    if (!bytes) return '—';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
  }

  function genreLabel(value) {
    if (!value) return null;
    const entry = genreCatalog.find((g) => g.value === value);
    return entry ? entry.label : value;
  }

  function genreOptionsHtml(selected) {
    return ['<option value="">No genre</option>']
      .concat(genreCatalog.map((g) => `<option value="${escapeHtml(g.value)}" ${g.value === selected ? 'selected' : ''}>${escapeHtml(g.label)}</option>`))
      .join('');
  }

  // La couverture est un fichier du disque servi avec un ETag calculé sur sa
  // taille et sa date : pas besoin du compteur de révision des fiches papier,
  // le navigateur revalide et voit tout de suite un remplacement.
  function coverUrl(doc) {
    return `/api/documents/${doc.id}/cover`;
  }

  // En mode plein texte, l'ordre vient de la pertinence et les indicateurs
  // d'anomalie ne s'appliquent pas : les contrôles correspondants sont désactivés
  // plutôt que d'être ignorés en silence.
  function textMode() {
    return inTextToggle.checked && searchInput.value.trim().length > 0;
  }

  function syncControls() {
    const inText = inTextToggle.checked;
    sortSelect.disabled = inText;
    flagInputs.forEach((i) => { i.disabled = inText; });
    sortSelect.title = inText ? 'Sorted by relevance in full-text mode' : 'Sort';
  }

  function buildQuery() {
    const params = new URLSearchParams();
    if (searchInput.value.trim()) params.set('q', searchInput.value.trim());
    if (formatSelect.value) params.set('format', formatSelect.value);
    if (genreSelect.value) params.set('genre', genreSelect.value);
    if (seriesSelect.value) params.set('series', seriesSelect.value);
    if (textMode()) {
      params.set('in_text', '1');
      return params.toString();
    }
    if (sortSelect.value && sortSelect.value !== 'title') params.set('sort', sortSelect.value);
    for (const input of flagInputs) {
      if (input.checked) params.set(input.dataset.flag, '1');
    }
    return params.toString();
  }

  function uiLang() {
    return localStorage.getItem('irl-books:lang') || 'fr';
  }

  async function loadGenres() {
    const res = await fetch(`/api/genres?lang=${encodeURIComponent(uiLang())}`);
    const data = await res.json();
    genreCatalog = data.genres;

    const current = genreTargetSelect.value;
    genreTargetSelect.innerHTML = '<option value="">🏷️ Change genre…</option>'
      + '<option value="__none__">No genre</option>'
      + genreCatalog.map((g) => `<option value="${escapeHtml(g.value)}">${escapeHtml(g.label)}</option>`).join('');
    genreTargetSelect.value = current;
  }

  // Les facettes sont recomptées à chaque écriture : après une correction de
  // genre ou de série, les compteurs des filtres doivent suivre.
  async function loadFacets() {
    const res = await fetch('/api/documents/facets');
    const data = await res.json();

    const fill = (select, items, allLabel, labelFn) => {
      const current = select.value;
      select.innerHTML = `<option value="">${allLabel}</option>`
        + items.map((it) => `<option value="${escapeHtml(it.value)}">${escapeHtml(labelFn ? labelFn(it) : it.value)} (${it.count})</option>`).join('');
      select.value = current;
    };

    depositMaxBytes = data.deposit_max_bytes || Infinity;
    fill(formatSelect, data.formats, 'All formats');
    fill(seriesSelect, data.series, 'All series');

    const currentGenre = genreSelect.value;
    genreSelect.innerHTML = '<option value="">All genres</option>'
      + (data.genres || []).map((it) => `<option value="${escapeHtml(it.value)}">${escapeHtml(genreLabel(it.value) || it.value)} (${it.count})</option>`).join('')
      + `<option value="(aucun)">No genre (${data.no_genre_count || 0})</option>`;
    genreSelect.value = currentGenre;

    return data;
  }

  function toggleSelect(id, checked) {
    if (checked) selectedIds.add(id);
    else selectedIds.delete(id);
    updateSelectionUI();
  }

  function updateSelectionUI() {
    selectionCount.textContent = `${selectedIds.size} selected`;
    genreBtn.disabled = selectedIds.size === 0 || !genreTargetSelect.value;
    const idsOnPage = currentDocs.map((d) => d.id);
    selectAllCheckbox.checked = idsOnPage.length > 0 && idsOnPage.every((id) => selectedIds.has(id));
  }

  function setSelectMode(on) {
    selectMode = on;
    selectionBar.classList.toggle('hidden', !on);
    document.body.classList.toggle('select-mode', on);
    if (!on) {
      selectedIds.clear();
      grid.querySelectorAll('.card').forEach((c) => {
        c.classList.remove('selected');
        const input = c.querySelector('.card-select-input');
        if (input) input.checked = false;
      });
    }
    updateSelectionUI();
  }

  function renderCard(doc) {
    const card = document.createElement('div');
    card.className = 'card' + (selectedIds.has(doc.id) ? ' selected' : '');
    card.dataset.id = doc.id;

    const badges = [];
    // Lien direct vers le fichier : le geste le plus fréquent sur un document ne
    // passe pas par la fiche. Le navigateur choisit d'ouvrir ou de télécharger
    // selon le format.
    if (doc.format) {
      badges.push(doc.file_count
        ? `<a class="badge location" href="/api/documents/${doc.id}/file" target="_blank" rel="noopener" title="Open ${escapeHtml(doc.format)}">${escapeHtml(doc.format)}</a>`
        : `<span class="badge location">${escapeHtml(doc.format)}</span>`);
    }
    badges.push(`<span class="badge genre">${escapeHtml(genreLabel(doc.genre) || 'No genre')}</span>`);
    if (doc.missing_count) badges.push('<span class="badge loaned">Missing</span>');
    else if (!doc.file_count) badges.push('<span class="badge loaned">No file</span>');

    const subtitle = [doc.pub_year, formatSize(doc.size)].filter(Boolean).join(' · ');

    card.innerHTML = `
      <div class="cover-wrap">
        <label class="card-select">
          <input type="checkbox" class="card-select-input" ${selectedIds.has(doc.id) ? 'checked' : ''}>
        </label>
        <img loading="lazy" src="${coverUrl(doc)}" alt="${escapeHtml(doc.title)}">
        <div class="badges">${badges.join('')}</div>
      </div>
      <div class="meta">
        <p class="title">${escapeHtml(doc.title)}</p>
        <p class="authors">${escapeHtml(doc.authors.join(', ') || '—')}</p>
        <p class="isbn">${escapeHtml(subtitle || '—')}</p>
        ${doc.snippet ? `<p class="doc-snippet">${doc.snippet}</p>` : ''}
      </div>
    `;

    card.querySelector('.card-select-input').addEventListener('change', (e) => {
      toggleSelect(doc.id, e.target.checked);
      card.classList.toggle('selected', e.target.checked);
    });

    card.addEventListener('click', (e) => {
      if (e.target.closest('a.badge')) { e.stopPropagation(); return; }
      if (e.target.closest('.badge.genre')) {
        e.stopPropagation();
        openQuickGenre(doc);
        return;
      }
      if (!selectMode) { openDetail(doc.id); return; }
      if (e.target.closest('.card-select')) return;
      const input = card.querySelector('.card-select-input');
      input.checked = !input.checked;
      input.dispatchEvent(new Event('change'));
    });
    return card;
  }

  function openQuickGenre(doc) {
    quickGenreDocId = doc.id;
    quickGenreTitle.textContent = doc.title;
    quickGenreStatus.textContent = '';
    quickGenreSelect.innerHTML = genreOptionsHtml(doc.genre);
    quickGenreOverlay.classList.remove('hidden');
  }

  quickGenreSelect.addEventListener('change', async () => {
    const genre = quickGenreSelect.value || null;
    quickGenreSelect.disabled = true;
    quickGenreStatus.textContent = 'Saving…';
    try {
      const res = await fetch(`/api/documents/${quickGenreDocId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ genre }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unknown error');
      quickGenreOverlay.classList.add('hidden');
      await loadDocuments();
    } catch (e) {
      quickGenreStatus.textContent = e.message;
    } finally {
      quickGenreSelect.disabled = false;
    }
  });

  async function loadDocuments() {
    const qs = buildQuery();
    status.textContent = 'Loading…';
    const res = await fetch(`/api/documents${qs ? '?' + qs : ''}`);
    const docs = await res.json();
    currentDocs = docs;
    grid.innerHTML = '';
    for (const doc of docs) grid.appendChild(renderCard(doc));
    empty.classList.toggle('hidden', docs.length > 0);
    const bytes = docs.reduce((sum, d) => sum + (d.size || 0), 0);
    const label = `${docs.length} document${docs.length !== 1 ? 's' : ''} · ${formatSize(bytes)}`;
    status.textContent = textMode() ? `${label} · by relevance` : label;
    updateSelectionUI();
  }

  function debouncedLoad() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(loadDocuments, 200);
  }

  searchInput.addEventListener('input', debouncedLoad);
  inTextToggle.addEventListener('change', () => { syncControls(); loadDocuments(); });
  [formatSelect, genreSelect, seriesSelect, sortSelect].forEach((el) => el.addEventListener('change', loadDocuments));
  flagInputs.forEach((i) => i.addEventListener('change', loadDocuments));

  selectToggleBtn.addEventListener('click', () => setSelectMode(!selectMode));
  cancelSelectBtn.addEventListener('click', () => setSelectMode(false));
  genreTargetSelect.addEventListener('change', updateSelectionUI);

  selectAllCheckbox.addEventListener('change', () => {
    const idsOnPage = currentDocs.map((d) => d.id);
    if (selectAllCheckbox.checked) idsOnPage.forEach((id) => selectedIds.add(id));
    else idsOnPage.forEach((id) => selectedIds.delete(id));
    grid.querySelectorAll('.card').forEach((card) => {
      const id = Number(card.dataset.id);
      const checked = selectedIds.has(id);
      card.classList.toggle('selected', checked);
      const input = card.querySelector('.card-select-input');
      if (input) input.checked = checked;
    });
    updateSelectionUI();
  });

  genreBtn.addEventListener('click', async () => {
    const raw = genreTargetSelect.value;
    if (!raw || !selectedIds.size) return;
    const genre = raw === '__none__' ? null : raw;
    genreBtn.disabled = true;
    status.textContent = 'Applying genre…';
    try {
      const res = await fetch('/api/documents/set-genre', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [...selectedIds], genre }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unknown error');
      setSelectMode(false);
      await loadDocuments();
    } catch (e) {
      status.textContent = e.message;
    } finally {
      genreBtn.disabled = false;
    }
  });

  async function openDetail(id, { autoLookup = false } = {}) {
    await window.DocDetail.open({
      id,
      autoLookup,
      container: detailContent,
      overlay: detailOverlay,
      genreOptionsHtml,
      onSaved: async (patch) => {
        if ('genre' in patch || 'series' in patch) await loadFacets();
        await loadDocuments();
      },
      onDeleted: async () => {
        await loadFacets();
        await loadDocuments();
      },
    });
  }

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('.overlay').classList.add('hidden'));
  });
  document.querySelectorAll('.overlay').forEach((overlay) => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.classList.add('hidden');
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('.overlay:not(.hidden)').forEach((o) => o.classList.add('hidden'));
  });

  // --- Dépôt de PDF -----------------------------------------------------------

  const DEPOSIT_RESULTS = {
    added: 'added',
    duplicate: 'already in the library',
    restored: 'file was missing, now reattached to its record',
  };

  // Envoie un fichier et renvoie `{ status, document }`, ou lève une erreur au
  // message affichable. `onProgress` reçoit la part envoyée, de 0 à 1.
  // XMLHttpRequest parce que `fetch` ne donne pas la progression d'un envoi.
  function sendPdf(file, onProgress) {
    // Le serveur refuserait aussi, mais seulement après la fin de l'envoi vu du
    // navigateur : autant ne pas envoyer des gigaoctets pour rien.
    if (file.size > depositMaxBytes) {
      return Promise.reject(new Error(`File too large (limit: ${formatSize(depositMaxBytes)}).`));
    }
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      // Quitter la page couperait l'envoi : le navigateur demande confirmation.
      // Une fonction par envoi : dans un lot, le suivant pose la sienne avant que
      // celui-ci ne retire la sienne.
      const confirmLeave = (e) => { e.preventDefault(); e.returnValue = ''; };
      window.addEventListener('beforeunload', confirmLeave);
      xhr.addEventListener('loadend', () => window.removeEventListener('beforeunload', confirmLeave));
      xhr.open('POST', `/api/documents/deposit?name=${encodeURIComponent(file.name)}`);
      // Fixé ici : certains systèmes ne donnent aucun type au fichier choisi, et
      // c'est le serveur qui juge du contenu.
      xhr.setRequestHeader('Content-Type', 'application/pdf');
      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) onProgress(e.loaded / e.total);
      });
      xhr.addEventListener('load', () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch { /* réponse non JSON */ }
        if (xhr.status >= 200 && xhr.status < 300 && data.document) resolve(data);
        else reject(new Error(data.error || `Upload failed (HTTP ${xhr.status})`));
      });
      xhr.addEventListener('error', () => reject(new Error('Upload failed: connection lost.')));
      xhr.addEventListener('abort', () => reject(new Error('Upload cancelled.')));
      xhr.send(file);
    });
  }

  async function depositOne(file) {
    depositBtn.disabled = true;
    depositBar.classList.remove('hidden');
    depositProgress.classList.remove('hidden');
    depositProgress.value = 0;
    depositSummary.textContent = `${file.name} · uploading…`;
    try {
      const { status: result, document: doc } = await sendPdf(file, (part) => {
        depositProgress.value = Math.round(part * 100);
        // Envoi fini, réponse pas encore là : le serveur lit le PDF.
        depositSummary.textContent = part < 1
          ? `${file.name} · uploading ${Math.floor(part * 100)}%`
          : `${file.name} · processing…`;
      });
      depositSummary.textContent = `${file.name} · ${DEPOSIT_RESULTS[result] || result}`;
      await openDetail(doc.id, { autoLookup: result === 'added' });
      await loadFacets();
      await loadDocuments();
    } catch (e) {
      depositSummary.textContent = `${file.name} · ${e.message}`;
    } finally {
      depositProgress.classList.add('hidden');
      depositBtn.disabled = false;
    }
  }

  // Ligne d'un fichier dans le bilan d'un lot. Les noms de fichiers ne passent
  // que par `textContent` : ils peuvent contenir du HTML.
  function addDepositRow(file) {
    const row = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = file.name;
    name.title = file.name;
    const progress = document.createElement('progress');
    progress.max = 100;
    progress.value = 0;
    const result = document.createElement('span');
    result.className = 'result';
    result.textContent = 'waiting';
    row.append(name, progress, result);
    depositList.append(row);

    const finish = (text) => {
      progress.remove();
      result.textContent = text;
    };
    return {
      start() {
        result.textContent = 'uploading…';
        // La liste défile : le fichier en cours doit rester visible.
        depositList.scrollTop = row.offsetTop - depositList.offsetTop;
      },
      progress(part) {
        progress.value = Math.round(part * 100);
        if (part === 1) result.textContent = 'processing…';
      },
      done(label, doc) {
        finish(label);
        const open = document.createElement('button');
        open.className = 'secondary';
        open.textContent = 'Open record';
        open.addEventListener('click', () => openDetail(doc.id));
        row.append(open);
      },
      fail(message) {
        finish(message);
        result.classList.add('error');
      },
    };
  }

  // Un lot n'ouvre aucune fiche : le bilan donne accès à chacune.
  async function depositMany(files) {
    depositBtn.disabled = true;
    depositBar.classList.remove('hidden');
    depositList.classList.remove('hidden');
    const rows = files.map(addDepositRow);
    const counts = new Map();
    const count = (label) => counts.set(label, (counts.get(label) || 0) + 1);
    try {
      for (const [i, file] of files.entries()) {
        depositSummary.textContent = `Adding file ${i + 1} of ${files.length}…`;
        rows[i].start();
        try {
          const { status: result, document: doc } = await sendPdf(file, rows[i].progress);
          const label = DEPOSIT_RESULTS[result] || result;
          rows[i].done(label, doc);
          count(label);
        } catch (e) {
          rows[i].fail(e.message);
          count('failed');
        }
      }
      depositSummary.textContent = [`${files.length} files`,
        ...[...counts].map(([label, n]) => `${n} ${label}`)].join(' · ');
      await loadFacets();
      await loadDocuments();
    } catch (e) {
      // Le bilan reste juste : seule la grille n'a pas pu être rechargée.
      status.textContent = e.message;
    } finally {
      depositBtn.disabled = false;
    }
  }

  // Le bouton désactivé signale un dépôt en cours : un seul à la fois.
  function depositFiles(files) {
    if (!files.length || depositBtn.disabled) return;
    depositList.replaceChildren();
    depositList.classList.add('hidden');
    if (files.length === 1) depositOne(files[0]);
    else depositMany(files);
  }

  depositBtn.addEventListener('click', () => depositInput.click());
  depositInput.addEventListener('change', () => {
    depositFiles([...depositInput.files]);
    // Vidé pour que choisir de nouveau les mêmes fichiers déclenche `change`. Les
    // fichiers déjà pris restent lisibles.
    depositInput.value = '';
  });

  // Glisser-déposer. Écouté sur toute la page, car le navigateur ouvrirait à la
  // place du site un fichier lâché hors de la zone.
  let internalDrag = false; // une couverture glissée s'annonce aussi comme un fichier
  document.addEventListener('dragstart', () => { internalDrag = true; });
  document.addEventListener('dragend', () => { internalDrag = false; });

  const carriesFiles = (e) => !internalDrag && !!e.dataTransfer && e.dataTransfer.types.includes('Files');

  // `dragover` se répète tant que le fichier est au-dessus de la page, même
  // immobile : son silence dit que le glisser est sorti ou abandonné.
  let dragTimer = null;
  function showDrag(dragging, overZone) {
    clearTimeout(dragTimer);
    if (dragging) dragTimer = setTimeout(() => showDrag(false, false), 600);
    document.body.classList.toggle('dragging-files', dragging);
    dropZone.classList.toggle('drop-target', overZone);
  }

  document.addEventListener('dragover', (e) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    const accepted = !depositBtn.disabled && dropZone.contains(e.target);
    e.dataTransfer.dropEffect = accepted ? 'copy' : 'none';
    showDrag(!depositBtn.disabled, accepted);
  });
  document.addEventListener('drop', (e) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    showDrag(false, false);
    if (dropZone.contains(e.target)) depositFiles([...e.dataTransfer.files]);
  });

  // --- Indexation du texte -------------------------------------------------
  //
  // Le travail dure vingt à quarante minutes côté serveur : la page ne fait que
  // sonder son état. Le sondage s'arrête dès que le travail est fini, pour ne pas
  // interroger le serveur indéfiniment.
  let indexPollTimer = null;

  function renderIndexState(state) {
    const running = !!state.running;
    const pending = state.pending;

    indexStartBtn.classList.toggle('hidden', running);
    indexCancelBtn.classList.toggle('hidden', !running);
    indexProgress.classList.toggle('hidden', !running || !state.total);

    // L'indexation est incrémentale : un document indexé n'est jamais repris.
    // Mais la barre ne connaissait que le travail du tour en cours, si bien
    // qu'après un redémarrage elle repartait de 0 % — ce qui donne l'impression
    // d'un retour au début alors que le tour ne porte plus que sur ce qui reste.
    // On situe donc la progression sur le corpus entier, et on nomme ce qui était
    // déjà fait avant ce tour.
    const corpus = state.corpus;
    const already = corpus != null && state.total != null ? Math.max(0, corpus - state.total) : 0;

    if (running) {
      const overall = already + state.processed;
      const pct = corpus ? Math.round((overall / corpus) * 100) : 0;
      indexProgress.value = pct;
      const current = state.current ? ` · ${state.current.title}` : '';
      const resumed = already ? ` (${already} already indexed before this run)` : '';
      indexSummary.textContent = corpus
        ? `Indexing ${overall}/${corpus} (${pct}%)${resumed}`
          + ` · ${state.processed}/${state.total} this run · ${state.failed} failed${current}`
        : `Indexing ${state.processed}/${state.total} · ${state.failed} failed${current}`;
    } else if (state.error) {
      indexSummary.textContent = `Indexing stopped: ${state.error}`;
    } else if (state.finished) {
      indexSummary.textContent = `Indexed ${state.indexed} document(s)`
        + (state.empty ? `, ${state.empty} with no usable text` : '')
        + (state.failed ? `, ${state.failed} failed` : '')
        + (pending ? ` · ${pending} still to do` : ' · index up to date');
    } else if (pending === null) {
      indexSummary.textContent = 'Full-text index unavailable';
    } else if (pending === 0) {
      indexSummary.textContent = 'Full-text index up to date';
    } else if (state.index_lost > 0) {
      // La seule situation où du travail déjà fait doit être refait : l'index
      // n'est plus là alors que les fiches se disent indexées. Le nommer évite
      // d'attribuer la reprise à une indexation qui « ne serait pas
      // incrémentale », et pointe la vraie cause — un fichier d'index perdu.
      indexSummary.textContent = `${state.index_lost} document(s) were indexed but the index file no longer holds them`
        + ' — it was emptied or lost, so their text has to be extracted again.'
        + (pending > state.index_lost ? ` ${pending - state.index_lost} others were never indexed.` : '');
    } else if (corpus && corpus > pending) {
      // Le cas courant : dire ce qui est déjà en place, pour qu'un « Index
      // text » relancé ne soit pas pris pour un travail repartant de zéro.
      indexSummary.textContent = `${corpus - pending} of ${corpus} indexed · ${pending} still to do`;
    } else {
      indexSummary.textContent = `${pending} document(s) not indexed yet`;
    }

    // Le journal ne retient que les anomalies : un PDF sans couche texte est
    // presque toujours un scan, et c'est la liste de ce qui gagnerait une OCR.
    const entries = state.log || [];
    indexLogWrap.classList.toggle('hidden', entries.length === 0);
    if (entries.length) {
      indexLog.innerHTML = entries.map((e) => `<li>${escapeHtml(e.title || '#' + e.id)}`
        + ` — ${escapeHtml(e.status === 'empty' ? 'no text (scan?)' : e.error || e.status)}</li>`).join('');
    }

    // Une seule condition pour continuer à sonder : le travail tourne encore.
    if (running) {
      if (!indexPollTimer) indexPollTimer = setInterval(pollIndex, 1500);
    } else if (indexPollTimer) {
      clearInterval(indexPollTimer);
      indexPollTimer = null;
      loadFacets();
      loadDocuments();
    }
  }

  async function pollIndex() {
    try {
      const res = await fetch('/api/documents/index');
      renderIndexState(await res.json());
    } catch {
      // Serveur momentanément occupé par une extraction : on réessaiera au
      // prochain tour plutôt que d'afficher une erreur passagère.
    }
  }

  indexStartBtn.addEventListener('click', async () => {
    indexStartBtn.disabled = true;
    try {
      const res = await fetch('/api/documents/index', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unknown error');
      renderIndexState({ ...data, pending: null });
    } catch (e) {
      indexSummary.textContent = e.message;
    } finally {
      indexStartBtn.disabled = false;
    }
  });

  indexCancelBtn.addEventListener('click', async () => {
    indexCancelBtn.disabled = true;
    try {
      await fetch('/api/documents/index/cancel', { method: 'POST' });
    } finally {
      indexCancelBtn.disabled = false;
    }
  });

  // --- Scan natif ------------------------------------------------------------
  //
  // Catalogue directement les PDF de LIBRARY_ROOT (sans Calibre) : nouveaux
  // documents, renommages/déplacements suivis par empreinte, disparitions
  // marquées manquantes. Même protocole de sondage que l'indexation du texte.
  let scanPollTimer = null;

  function renderScanState(state) {
    const running = !!state.running;

    scanStartBtn.classList.toggle('hidden', running);
    scanCancelBtn.classList.toggle('hidden', !running);
    scanProgress.classList.toggle('hidden', !running || !state.total);

    if (running) {
      const pct = state.total ? Math.round((state.processed / state.total) * 100) : 0;
      scanProgress.value = pct;
      const current = state.current ? ` · ${state.current.dir}/${state.current.file_name}` : '';
      scanSummary.textContent = state.total
        ? `Scanning ${state.processed}/${state.total} (${pct}%)`
          + ` · ${state.added} new · ${state.moved} moved · ${state.missing} missing${current}`
        : `Scanning…${current}`;
    } else if (state.error) {
      scanSummary.textContent = `Scan stopped: ${state.error}`;
    } else if (state.finished) {
      scanSummary.textContent = state.stopped
        ? `Scan interrupted · ${state.added} new, ${state.moved} moved, ${state.upToDate} unchanged so far`
        : `Scan complete: ${state.added} new, ${state.moved} moved/renamed, `
          + `${state.upToDate} unchanged, ${state.missing} missing`
          + (state.nonPdf ? ` · ${state.nonPdf} non-PDF file(s) reported` : '')
          + (state.extractionFailed ? ` · ${state.extractionFailed} pdfinfo failure(s)` : '');
    } else {
      scanSummary.textContent = 'Scan the library for PDF added or changed outside Calibre';
    }

    const entries = state.log || [];
    scanLogWrap.classList.toggle('hidden', entries.length === 0);
    if (entries.length) {
      scanLog.innerHTML = entries.map((e) => `<li>${e.status === 'moved' ? 'moved' : 'new'}`
        + ` — ${escapeHtml(e.dir ? `${e.dir}/${e.file_name}` : e.file_name)}</li>`).join('');
    }

    if (running) {
      if (!scanPollTimer) scanPollTimer = setInterval(pollScan, 1500);
    } else if (scanPollTimer) {
      clearInterval(scanPollTimer);
      scanPollTimer = null;
      loadFacets();
      loadDocuments();
    }
  }

  async function pollScan() {
    try {
      const res = await fetch('/api/documents/scan');
      renderScanState(await res.json());
    } catch {
      // Serveur momentanément occupé (hachage d'un gros PDF) : on réessaiera.
    }
  }

  scanStartBtn.addEventListener('click', async () => {
    scanStartBtn.disabled = true;
    try {
      const res = await fetch('/api/documents/scan', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unknown error');
      renderScanState(data);
    } catch (e) {
      scanSummary.textContent = e.message;
    } finally {
      scanStartBtn.disabled = false;
    }
  });

  scanCancelBtn.addEventListener('click', async () => {
    scanCancelBtn.disabled = true;
    try {
      await fetch('/api/documents/scan/cancel', { method: 'POST' });
    } finally {
      scanCancelBtn.disabled = false;
    }
  });

  (async () => {
    syncControls();
    await loadGenres();
    await loadFacets();
    await loadDocuments();
    indexBar.classList.remove('hidden');
    await pollIndex();
    scanBar.classList.remove('hidden');
    await pollScan();
  })();
})();
