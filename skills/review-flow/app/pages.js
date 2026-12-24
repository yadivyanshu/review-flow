/* Turns the changes and flows.json into the pages of the review: one per flow, then everything that is in no flow, so that nothing is hidden. */
const { differences } = require('./differences');

const REST = 'Everything else';
const escaped = text => text.replace(/[&<>"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[character]));

/** Code as lines of coloured words, with the names that lead somewhere as links. */
const colouring = ts => {
  if (!ts) return code => code.split('\n').map(escaped);
  const { TokenClass } = ts;
  const colours = { [TokenClass.Keyword]: 'k', [TokenClass.Comment]: 'c', [TokenClass.StringLiteral]: 's', [TokenClass.NumberLiteral]: 'n', [TokenClass.RegExpLiteral]: 's' };
  const classifier = ts.createClassifier();
  return (code, links = {}) => {
    let state = ts.EndOfLineState.None;
    return code.split('\n').map(line => {
      const { entries, finalLexState } = classifier.getClassificationsForLine(line, state, true);
      let from = 0;
      state = finalLexState;
      return entries.map(({ length, classification }) => {
        const word = line.slice(from, from + length);
        from += length;
        if (classification === TokenClass.Identifier && Object.prototype.hasOwnProperty.call(links, word)) return `<a data-go="${escaped(links[word])}">${escaped(word)}</a>`;
        return colours[classification] ? `<i class="${colours[classification]}">${escaped(word)}</i>` : escaped(word);
      }).join('');
    });
  };
};

/** The lines of a piece: the code as it is now, with the removed lines in between when it existed before. */
const rowsOf = (piece, coloured, links) => {
  const isCode = !['file', 'test'].includes(piece.kind) || /\.[cm]?[jt]sx?$/.test(piece.file);
  const paint = isCode ? coloured : code => code.split('\n').map(escaped);
  const isCompared = ['changed', 'removed', 'moved'].includes(piece.status);
  const lines = isCompared ? differences(piece.before, piece.code) : piece.code.split('\n').map(text => [' ', text]);
  const now = paint(piece.code, links);
  const old = isCompared ? paint(piece.before) : [];
  let at = 0;
  let was = 0;
  return lines.map(([sign, text]) => {
    const html = sign === '-' ? old[was] : now[at];
    const line = sign === '-' || piece.line === null ? null : piece.line + at;
    if (sign !== '+') was += 1;
    if (sign !== '-') at += 1;
    return { sign, text, html: html ?? '', line };
  });
};

const buildPages = (repository, { title, flows = [], explain = {} }) => {
  const { pieces, notShown, from } = repository.read();
  const { usesOf, isChanged } = repository;
  const kind = id => pieces.get(id).kind;
  const changed = id => isChanged(pieces.get(id));

  /** Functions in the order they are reached, each with the changed constants it is first to use; changed types apart. */
  const flowOf = ({ start = [], also = [] }) => {
    const starts = start.filter(id => pieces.has(id));
    const relevant = repository.relevantFrom(starts);
    const seen = new Set();
    const steps = [];
    const types = [];
    const visit = (id, by) => {
      if (seen.has(id) || !relevant.has(id)) return;
      seen.add(id);
      const next = usesOf(id).ids;
      if (kind(id) === 'type') {
        if (changed(id)) types.push(id);
        next.forEach(other => visit(other, by));
        return;
      }
      const step = { id, by, values: [] };
      steps.push(step);
      const attach = value => {
        if (seen.has(value) || !relevant.has(value)) return;
        seen.add(value);
        step.values.push(value);
        usesOf(value).ids.forEach(other => (kind(other) === 'value' && changed(other) ? attach(other) : visit(other, id)));
      };
      next.filter(other => kind(other) === 'value' && changed(other)).forEach(attach);
      next.forEach(other => visit(other, id));
    };
    starts.forEach(id => { relevant.add(id); visit(id, null); });
    also.filter(id => pieces.has(id) && !seen.has(id)).forEach(id => { seen.add(id); (kind(id) === 'type' ? types.push(id) : steps.push({ id, by: null, values: [] })); });
    return { steps, types };
  };

  const pages = flows.map(flow => ({ id: flow.id, title: flow.title, group: flow.group ?? 'Flows', about: flow.about ?? '', start: flow.start ?? [], ...flowOf(flow) }));
  const covered = new Set(pages.flatMap(page => [...page.steps.flatMap(step => [step.id, ...step.values]), ...page.types]));
  const left = [...pieces.values()].filter(piece => isChanged(piece) && !covered.has(piece.id));
  const rest = (id, name, about, found) => {
    const steps = found.filter(piece => piece.kind !== 'type').map(piece => ({ id: piece.id, by: null, values: [] }));
    const types = found.filter(piece => piece.kind === 'type').map(piece => piece.id);
    if (found.length) pages.push({ id, title: name, group: REST, about, start: [], steps, types });
  };
  const isPlain = ({ kind: of }) => ['imports', 'file', 'test'].includes(of);
  rest('other-code', flows.length ? 'Code in no flow' : 'Changed code', flows.length ? 'Changed code that none of the flows goes through.' : '', left.filter(piece => !isPlain(piece)));
  rest('tests', 'Tests', '', left.filter(piece => piece.kind === 'test'));
  rest('files', 'Other files', 'Settings, documents and other files that are not split into functions.', left.filter(piece => piece.kind === 'file'));
  rest('imports', 'Import lines', 'What each file imports and passes on. A quick look is enough.', left.filter(piece => piece.kind === 'imports'));
  if (notShown.length) pages.push({ id: 'not-shown', title: 'Not shown here', group: REST, about: 'These files changed too, but this page does not show them.', start: [], steps: [], types: [], list: notShown });

  const coloured = colouring(repository.ts);
  const shownOf = id => {
    const { statement: _statement, before: _before, names: _names, ...piece } = pieces.get(id);
    const { links, ids } = usesOf(id);
    const { what, look } = explain[id] ?? {};
    return { ...piece, what, look, uses: ids.filter(other => !changed(other) && kind(other) !== 'type'), rows: rowsOf(pieces.get(id), coloured, links) };
  };
  /** An unchanged step is only a name on the page until it is opened. */
  const briefOf = id => { const { file, name, status, line, codeLine } = pieces.get(id); return { id, file, name, kind: kind(id), status, line, codeLine, what: explain[id]?.what, isBrief: true }; };
  const onPages = new Set(pages.flatMap(page => [...page.steps.flatMap(step => [step.id, ...step.values]), ...page.types]));
  const inFull = new Set(pages.flatMap(page => [...page.steps.flatMap(step => (step.values.length || changed(step.id) ? [step.id, ...step.values] : [])), ...page.types]));
  return { title: title ?? repository.branch, branch: repository.branch, base: repository.base, from: from.slice(0, 8), pages, pieces: Object.fromEntries([...onPages].map(id => [id, inFull.has(id) ? shownOf(id) : briefOf(id)])), shownOf };
};

module.exports = { buildPages };
