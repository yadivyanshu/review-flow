/*
 * The review page's server. It listens on this computer only. It reads the code but never changes it: comments and edits are kept in
 * review.json of the review folder, and "Send to Claude" writes outbox.json, which `review.js wait` is waiting for.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');

const { openRepository, hashOf } = require('./repository');
const { buildPages } = require('./pages');

const MOST_TEXT = 4 * 1024 * 1024;
const KINDS = ['comment', 'edit'];
const OUTCOMES = ['done', 'answered'];
const now = () => new Date().toISOString();
const json = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
const save = (file, value) => { fs.writeFileSync(`${file}.new`, JSON.stringify(value, null, 1)); fs.renameSync(`${file}.new`, file); };
const changedAt = file => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
const needed = (value, message, status = 400) => { if (!value) throw Object.assign(new Error(message), { status }); return value; };

const serve = folder => {
  const at = name => path.join(folder, name);
  const setup = json(at('setup.json'));
  const repository = openRepository(setup);
  const { port } = setup;
  const loadReview = () => json(at('review.json'), { approved: {}, notes: [], batches: [] });
  const saveReview = review => save(at('review.json'), review);

  // ---------- what the page shows ----------
  const wrongBranch = () => { const current = repository.currentBranch(); return current === setup.branch ? null : current; };
  let cache = { stamp: '' };
  const codeStamp = () => `${repository.stamp()}-${changedAt(at('flows.json'))}`;
  const build = () => {
    const other = wrongBranch();
    needed(!other, `The repository is on ${other} now. This review is about ${setup.branch}: switch back to go on.`, 409);
    const stamp = codeStamp();
    if (cache.stamp !== stamp) cache = { stamp, ...buildPages(repository, json(at('flows.json'), {})) };
    return cache;
  };
  const status = () => {
    const other = wrongBranch();
    return {
      code: other ? '' : hashOf(codeStamp()), review: changedAt(at('review.json')), runs: changedAt(at('runs.json')), wrongBranch: other,
      listening: Date.now() - changedAt(at('.listening')) < 12000
    };
  };
  const pieceOf = id => {
    const { pieces, shownOf } = build();
    if (pieces[id] && !pieces[id].isBrief) return pieces[id];
    return shownOf(needed(repository.read().pieces.has(id) && id, 'This code no longer exists. Reload the page.'));
  };
  /** Every piece in the review, and each changed file outside it as a whole, to see later what a batch changed. */
  const allNow = () => {
    const { pieces, leftOut } = repository.read();
    return new Map([...[...pieces].filter(([, { file }]) => repository.isIn(file)), ...leftOut]);
  };
  const snapshot = () => Object.fromEntries([...allNow()].map(([id, { code }]) => [id, code]));

  // ---------- what the page can change ----------
  const changes = {
    approve({ ids, ok }) {
      const review = loadReview();
      needed(Array.isArray(ids) && ids, 'ids is missing').forEach(id => {
        const { hash, code } = pieceOf(id);
        if (ok) review.approved[id] = { hash, code, at: now() }; else delete review.approved[id];
      });
      saveReview(review);
    },
    note({ id, page, piece = null, kind, row, text = '', after }) {
      const review = loadReview();
      const old = review.notes.find(note => note.id === id);
      needed(!old || old.status === 'draft', 'This note was already sent.');
      needed(KINDS.includes(kind), 'kind is missing');
      needed(kind === 'edit' ? typeof after === 'string' && piece : text.trim(), 'The note is empty.');
      const shown = piece === null ? { file: null, name: page, rows: [] } : pieceOf(piece);
      const at = shown.rows[row];
      const note = {
        id: old?.id ?? `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, status: 'draft', page, piece, kind, file: shown.file, name: shown.name,
        row, line: at?.line, lineText: at?.text, isRemovedLine: at?.sign === '-' || undefined, text: text.trim(),
        before: kind === 'edit' ? old?.before ?? shown.code : undefined, after, at: now()
      };
      review.notes = [...review.notes.filter(({ id: other }) => other !== note.id), note];
      saveReview(review);
      return note;
    },
    discard({ id }) {
      const review = loadReview();
      review.notes = review.notes.filter(note => note.id !== id || note.status !== 'draft');
      saveReview(review);
    },
    send() {
      build();
      const review = loadReview();
      const notes = review.notes.filter(note => note.status === 'draft');
      needed(notes.length, 'There is nothing to send yet.');
      const batch = { id: `b${review.batches.length + 1}`, at: now(), status: 'sent' };
      notes.forEach(note => Object.assign(note, { status: 'sent', batch: batch.id }));
      review.batches.push(batch);
      save(at(`before-${batch.id}.json`), snapshot());
      saveReview(review);
      const waiting = json(at('outbox.json'), { batches: [], notes: [] });
      save(at('outbox.json'), { batches: [...waiting.batches, batch.id], notes: [...waiting.notes, ...notes.map(({ status: _status, at: _at, row: _row, ...note }) => note)] });
    },
    /** For Claude: answers every note of a batch and closes it. The page then shows each piece that changed since it was sent. */
    answer({ batch: id, summary, replies = [] }) {
      const review = loadReview();
      const batch = needed(review.batches.find(({ id: other }) => other === id), `There is no batch "${id}".`);
      const notes = review.notes.filter(note => note.batch === id);
      needed(summary, 'summary is missing');
      replies.forEach(({ note: which, status: outcome, text }) => {
        const note = needed(notes.find(({ id: other }) => other === which), `There is no note "${which}" in batch ${id}.`);
        needed(OUTCOMES.includes(outcome) && text, `Note ${which} needs a text, and "done" or "answered" as its status.`);
        Object.assign(note, { status: outcome, reply: text });
      });
      const open = notes.filter(note => note.status === 'sent').map(({ id: which }) => which);
      needed(!open.length, `These notes have no answer yet: ${open.join(', ')}`);

      build();
      const earlier = json(at(`before-${id}.json`), {});
      const pieces = allNow();
      const before = piece => earlier[piece] ?? pieces.get(piece)?.before ?? '';
      const after = piece => pieces.get(piece)?.code ?? (piece.includes('#') ? '' : repository.textOf(piece));
      const changed = [...new Set([...Object.keys(earlier), ...pieces.keys()])].filter(piece => before(piece) !== after(piece))
        .map(piece => ({ piece, name: pieces.get(piece)?.name ?? piece.split('#').pop(), file: piece.split('#')[0], before: before(piece), after: after(piece) }));
      // A piece the person approved and edited themself stays approved when it now reads exactly as they wrote it.
      notes.filter(({ kind }) => kind === 'edit').forEach(({ piece, before: old, after: mine }) => {
        const current = pieces.get(piece);
        if (review.approved[piece]?.code === old && current?.code === mine) review.approved[piece] = { hash: current.hash, code: mine, at: now() };
      });
      Object.assign(batch, { status: 'done', summary, changed, doneAt: now() });
      saveReview(review);
      fs.rmSync(at(`before-${id}.json`), { force: true });
    }
  };

  // ---------- web ----------
  const FILES = { '/': ['page.html', 'text/html'], '/page.js': ['page.js', 'text/javascript'], '/differences.js': ['differences.js', 'text/javascript'], '/page.css': ['page.css', 'text/css'] };
  const answer = (response, code, value, type = 'application/json') => {
    response.writeHead(code, {
      'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'default-src \'self\'; style-src \'self\' \'unsafe-inline\'; frame-ancestors \'self\''
    });
    response.end(type === 'application/json' ? JSON.stringify(value) : value);
  };
  const bodyOf = async request => {
    let text = '';
    for await (const part of request) {
      text += part;
      needed(text.length < MOST_TEXT, 'Too much text.');
    }
    return JSON.parse(text || '{}');
  };

  http.createServer(async (request, response) => {
    try {
      const { pathname, searchParams } = new URL(request.url, `http://localhost:${port}`);
      // Another website open in the browser must not be able to read the code or write notes.
      if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(request.headers.host)) return answer(response, 403, { error: 'Not from here.' });
      if (request.method === 'POST') {
        if (request.headers['x-review'] !== 'yes') return answer(response, 403, { error: 'Not from here.' });
        const name = pathname.replace(/^\/api\//, '');
        if (!Object.prototype.hasOwnProperty.call(changes, name)) return answer(response, 404, { error: 'Nothing here.' });
        return answer(response, 200, { result: changes[name](await bodyOf(request)), review: loadReview() });
      }
      if (FILES[pathname]) return answer(response, 200, fs.readFileSync(path.join(__dirname, FILES[pathname][0]), 'utf8'), FILES[pathname][1]);
      if (pathname === '/api/status') return answer(response, 200, { ...status(), folder });
      if (pathname === '/api/code') { const { shownOf: _shownOf, stamp: _stamp, ...shown } = build(); return answer(response, 200, { ...shown, review: loadReview() }); }
      if (pathname === '/api/review') return answer(response, 200, loadReview());
      if (pathname === '/api/piece') return answer(response, 200, pieceOf(searchParams.get('id')));
      if (pathname === '/api/runs') return answer(response, 200, { examples: json(at('runs.json'), { examples: [] }).examples.filter(({ flow }) => flow === searchParams.get('flow')) });
      return answer(response, 404, { error: 'Nothing here.' });
    } catch (error) {
      if (!error.status) console.error(error);
      return answer(response, error.status ?? 500, { error: error.status ? error.message : `Something went wrong in the review server: ${error.message}` });
    }
  }).listen(port, '127.0.0.1', () => console.log(`Review page: http://localhost:${port}`));
};

module.exports = { serve };
