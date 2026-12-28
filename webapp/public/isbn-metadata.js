// « Find metadata by ISBN » : cherche la notice d'un document dans les catalogues
// en ligne et la montre à côté des valeurs actuelles. Rien n'est enregistré sans
// que l'utilisateur l'ait coché.
//
// Les valeurs des catalogues viennent du réseau : elles ne passent que par
// `textContent`, jamais par du HTML.
window.IsbnMetadata = (() => {
  const FIELDS = [
    { field: 'title', label: 'Title', from: (r) => r.title },
    { field: 'authors', label: 'Author(s)', from: (r) => (r.authors && r.authors.length ? r.authors : null) },
    { field: 'publisher', label: 'Publisher', from: (r) => r.publisher },
    { field: 'pub_year', label: 'Year', from: (r) => r.publishing_year },
    { field: 'isbn', label: 'ISBN', from: (r) => r.isbn },
  ];

  const cleanIsbn = (raw) => raw.replace(/[^0-9Xx]/g, '').toUpperCase();
  const asText = (value) => (Array.isArray(value) ? value.join(', ') : String(value));

  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function button(className, text, onClick) {
    const el = element('button', className, text);
    el.type = 'button';
    el.addEventListener('click', onClick);
    return el;
  }

  async function getJson(url) {
    const res = await fetch(url);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Search failed (HTTP ${res.status})`);
    return data;
  }

  // `fieldInput(champ)` donne le champ de saisie du panneau : c'est lui, et non
  // la fiche chargée à l'ouverture, qui porte la valeur actuelle. `save(patch)`
  // enregistre et renvoie vrai si c'est fait.
  function attach({ root, docId, fieldInput, save }) {
    const status = element('p', 'isbn-metadata-status');
    status.setAttribute('role', 'status');
    const choices = element('div', 'isbn-choices');
    const comparison = element('div', 'isbn-comparison');
    root.append(
      button('secondary isbn-metadata-btn', 'Find metadata by ISBN', () => search()),
      status, choices, comparison,
    );

    // Une recherche plus récente rend les réponses des précédentes caduques.
    let latest = 0;
    let rows = [];

    const current = (field) => fieldInput(field).value.trim();

    function clearComparison() {
      rows = [];
      comparison.replaceChildren();
    }

    function same(field, value) {
      return field === 'isbn'
        ? cleanIsbn(current(field)) === cleanIsbn(value)
        : current(field) === asText(value);
    }

    function showComparison(record) {
      clearComparison();
      const proposals = FIELDS
        .map(({ field, label, from }) => ({ field, label, value: from(record) }))
        .filter(({ value }) => value);

      const apply = button('primary', 'Apply selected', async () => {
        const chosen = rows.filter((row) => row.checkbox.checked);
        apply.disabled = true;
        const saved = await save(Object.fromEntries(chosen.map((row) => [row.field, row.value])));
        if (saved) {
          status.textContent = '';
          choices.replaceChildren();
          clearComparison();
        } else {
          status.textContent = 'Not saved, see the message below.';
          syncApply();
        }
      });
      const syncApply = () => { apply.disabled = !rows.some((row) => row.checkbox.checked); };

      const table = element('table');
      const head = element('tr');
      head.append(...['', 'Current', 'Found'].map((text) => element('th', '', text)));
      table.append(head);

      for (const { field, label, value } of proposals) {
        const line = element('tr');
        const name = element('label');
        const checkbox = element('input');
        checkbox.type = 'checkbox';
        checkbox.addEventListener('change', syncApply);
        name.append(checkbox, ` ${label}`);
        const nameCell = element('td');
        nameCell.append(name);
        const currentCell = element('td');
        line.append(nameCell, currentCell, element('td', '', asText(value)));
        table.append(line);

        const row = {
          field,
          value,
          checkbox,
          // Rappelé quand l'utilisateur corrige le champ pendant que la
          // comparaison est affichée : ce qu'il vient de saisir ne doit pas être
          // écrasé par une case cochée d'avance.
          sync() {
            const identical = same(field, value);
            currentCell.textContent = current(field) || '—';
            checkbox.checked = !current(field);
            checkbox.disabled = identical;
            line.classList.toggle('identical', identical);
            syncApply();
          },
        };
        rows.push(row);
        row.sync();
      }

      const actions = element('div', 'isbn-comparison-actions');
      actions.append(apply, button('secondary', 'Dismiss', () => {
        status.textContent = '';
        choices.replaceChildren();
        clearComparison();
      }));
      comparison.append(table, actions);
    }

    for (const { field } of FIELDS) {
      fieldInput(field).addEventListener('input', () => {
        rows.filter((row) => row.field === field).forEach((row) => row.sync());
      });
    }

    async function lookup(isbn, { run, silent }) {
      if (!silent) status.textContent = `Searching the online catalogs for ${isbn}…`;
      const record = await getJson(`/api/isbn-lookup/${encodeURIComponent(isbn)}?metadata_only=1`);
      if (run !== latest) return;
      if (!record.found) {
        clearComparison();
        if (!silent) status.textContent = `No record found for ISBN ${isbn} in the online catalogs.`;
        return;
      }
      status.textContent = `Record found for ISBN ${isbn}. Tick the values to use.`;
      showComparison({ ...record, isbn });
    }

    // Fait passer `task` pour la recherche en cours. En silence, un échec ne se
    // voit pas : l'utilisateur n'a rien demandé.
    async function start(task, { silent = false } = {}) {
      latest += 1;
      const run = latest;
      clearComparison();
      try {
        await task({ run, silent });
      } catch (e) {
        if (run === latest && !silent) status.textContent = e.message;
      }
    }

    function showChoices(isbns) {
      choices.replaceChildren(...isbns.map((isbn) => button('secondary', isbn, () => {
        start((context) => lookup(isbn, context));
      })));
    }

    function search({ silent = false } = {}) {
      return start(async (context) => {
        choices.replaceChildren();
        const typed = cleanIsbn(current('isbn'));
        if (typed) {
          await lookup(typed, context);
          return;
        }
        if (!silent) status.textContent = 'Looking for an ISBN in the PDF…';
        const { isbns } = await getJson(`/api/documents/${docId}/isbn-candidates`);
        if (context.run !== latest) return;
        if (!isbns.length) {
          if (!silent) status.textContent = 'No ISBN found in the first pages of the PDF. Enter it in the ISBN field and search again.';
        } else if (isbns.length === 1) {
          await lookup(isbns[0], context);
        } else {
          status.textContent = 'Several ISBNs found in the PDF. Choose the right edition:';
          showChoices(isbns);
        }
      }, { silent });
    }

    return { search };
  }

  return { attach };
})();
