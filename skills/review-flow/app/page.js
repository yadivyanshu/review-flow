const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[character]));
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const REST = 'Everything else';

let data;                       // pages, pieces, review
let seen = {};                  // last status, to notice changes
let runs = {};                  // examples per flow
const ui = { example: {}, open: {}, whole: {}, peek: {}, editing: {}, commenting: {} };

// ---------- talking to the server ----------
const get = async path => {
  const response = await fetch(path);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
};
const post = async (name, body = {}) => {
  const response = await fetch(`/api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Review': 'yes' }, body: JSON.stringify(body) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  data.review = answer.review;
  return answer.result;
};
let noticeTimer;
const tell = message => {
  $('#notice').textContent = message;
  $('#notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('#notice').hidden = true; }, 7000);
};

/** A changed constant is shown once, where it is first used; later flows only name it. */
const prepare = code => {
  const shown = new Set();
  code.pages.forEach(page => page.steps.forEach(step => {
    step.shared = step.values.filter(id => shown.has(id));
    step.values = step.values.filter(id => !shown.has(id));
    step.values.forEach(id => shown.add(id));
  }));
  return code;
};

// ---------- what is reviewed ----------
const idsOf = step => [step.id, ...step.values];
const isUntouched = id => data.pieces[id].status === 'same';
const stateOf = all => {
  const ids = all.filter(id => !isUntouched(id));
  const approvals = ids.map(id => data.review.approved[id]);
  if (ids.every((id, n) => approvals[n]?.hash === data.pieces[id].hash)) return 'ok';
  return ids.some((id, n) => approvals[n] && approvals[n].hash !== data.pieces[id].hash) ? 'changed' : 'open';
};
/** The first flow that uses a piece: it is reviewed there, and folded to one line in the flows after it. */
const homeOf = id => data.pages.find(page => page.steps.some(step => idsOf(step).includes(id)) || page.types.includes(id));
const ownTypes = page => page.types.filter(id => !isUntouched(id) && (homeOf(id) === page || stateOf([id]) === 'changed'));
const ownCards = page => [...page.steps.filter(step => !idsOf(step).every(isUntouched) && (homeOf(step.id) === page || stateOf(idsOf(step)) === 'changed')).map(idsOf),
  ...(ownTypes(page).length ? [ownTypes(page)] : [])];
const leftOn = page => ownCards(page).filter(ids => stateOf(ids) !== 'ok').length;
const lastBatch = () => data.review.batches[data.review.batches.length - 1];
const currentPage = () => {
  const id = decodeURIComponent(location.hash.slice(1));
  return id === 'changes' && lastBatch()?.status === 'done' ? { id: 'changes' } : data.pages.find(page => page.id === id) ?? data.pages[0];
};

// ---------- differences between two texts ----------
const FOLD_FROM = 6;
/** Rows far from any change are folded, unless there are only a few of them. */
const folded = (rows, isShown) => {
  const parts = [];
  rows.forEach((row, n) => {
    const kind = isShown(n) ? 'shown' : 'hidden';
    if (parts[parts.length - 1]?.kind !== kind) parts.push({ kind, rows: [] });
    parts[parts.length - 1].rows.push({ ...row, n });
  });
  return parts.map(part => (part.kind === 'hidden' && part.rows.length < FOLD_FROM ? { ...part, kind: 'shown' } : part));
};
const diffHtml = (before, after) => {
  const rows = differences(before, after).map(([sign, text]) => ({ sign, text }));
  return folded(rows, isNearChange(rows)).map(({ kind, rows: part }) => (kind === 'hidden' ? `<div class="skip">${plural(part.length, 'line')} not changed</div>`
    : part.map(({ sign, text }) => `<div class="line ${{ '-': 'minus', '+': 'plus' }[sign] ?? ''}"><b>${sign === ' ' ? '' : sign}</b><span>${esc(text) || ' '}</span></div>`).join(''))).join('');
};

// ---------- the example ----------
const stepsOf = page => new Set(page.steps.flatMap(idsOf));
const pathHtml = (steps, onPage) => steps.map(step => {
  const inner = pathHtml(step.steps, onPage);
  const nested = inner && `<ul class="path">${inner}</ul>`;
  const extra = `${step.times > 1 ? ` <small>${step.times} times</small>` : ''}${step.failed ? ' <span class="tag changed">refused here</span>' : ''}`;
  if (step.outside) return `<li><span class="outside"><b>${esc(step.outside)}</b></span>${extra}${nested}</li>`;
  const id = `${step.file}#${step.name}`;
  if (!onPage.has(id)) return inner;
  return `<li><button data-go="${esc(id)}">${esc(step.name)}</button>${extra} <small>${esc((data.pieces[id].what ?? '').split(/(?<=\.) /)[0])}</small>${nested}</li>`;
}).join('');
const findRun = (steps, file, name) => {
  let found;
  let times = 0;
  const visit = list => list.forEach(step => {
    if (step.name === name && step.file === file) { found ??= step; times += step.times; }
    visit(step.steps);
  });
  visit(steps);
  return found && { ...found, times };
};
const valueHtml = value => {
  const full = JSON.stringify(value, null, 2) ?? 'nothing';
  const short = JSON.stringify(value) ?? 'nothing';
  return short.length < 70 ? `<code>${esc(short)}</code>` : `<details><summary>${esc(short.slice(0, 220))}</summary><pre>${esc(full)}</pre></details>`;
};
const givenOf = run => {
  const entries = Object.entries(run.given);
  if (!entries.length) return undefined;
  return entries.length === 1 ? entries[0][1] : Object.fromEntries(entries.map(([name, value]) => [/^[{[]/.test(name) ? 'input' : name, value]));
};

// ---------- notes ----------
const STATUS = { draft: 'Not sent yet', sent: 'Claude is working on it', done: 'Done', answered: 'Answered' };
const noteHtml = note => `<div class="note">
  <div class="row"><span class="by">${note.kind === 'edit' ? 'Your edit' : 'Your comment'}</span><span class="quiet">${STATUS[note.status]}</span>
    ${note.status === 'draft' ? `<button class="link" data-do="${note.kind === 'edit' ? 'edit' : 'comment-again'}" data-piece="${esc(note.piece)}" data-note="${note.id}">Change</button><button class="link" data-do="discard" data-note="${note.id}">Discard</button>` : ''}</div>
  ${note.text ? `<p>${esc(note.text)}</p>` : ''}
  ${note.kind === 'edit' ? `<div>${diffHtml(note.before, note.after)}</div>` : ''}
  ${note.reply ? `<p class="answer"><span class="by">Claude</span> ${esc(note.reply)}</p>` : ''}</div>`;
const commentBox = key => `<div class="note"><label class="by" for="box-${esc(key)}">Your comment</label>
  <textarea id="box-${esc(key)}" data-key="${esc(key)}" rows="3" placeholder="What should change, or what is unclear?">${esc(ui.commenting[key].text)}</textarea>
  <div class="row"><button class="button go" data-do="save-comment" data-key="${esc(key)}">Save comment</button><button class="button plain" data-do="cancel-comment" data-key="${esc(key)}">Cancel</button></div></div>`;
/** The row a comment belongs to; after a change of the code, the row that still reads the same, else none. */
const placeOf = (note, piece) => (piece.rows[note.row]?.text === note.lineText ? note.row : piece.rows.findIndex(({ text }) => text === note.lineText));

// ---------- code ----------
const isEditable = piece => piece.status !== 'removed';
const blockHtml = (id, { shownIn, constants = [] } = {}) => {
  const piece = data.pieces[id];
  const editing = !shownIn && ui.editing[id];
  const isCompared = ['changed', 'removed', 'moved'].includes(piece.status);
  const byRow = {};
  const loose = [];
  if (!shownIn) {
    data.review.notes.filter(note => note.piece === id).forEach(note => {
      const row = note.kind === 'comment' && Number.isInteger(note.row) ? placeOf(note, piece) : -1;
      if (row >= 0) (byRow[row] ??= []).push(note); else loose.push(note);
    });
  }
  const rowHtml = ({ sign, html, line, n }) => {
    const key = `${id}@${n}`;
    const indent = html.match(/^[ \t]*/)[0];
    const width = [...indent].reduce((sum, character) => sum + (character === '\t' ? 2 : 1), 0);
    return `<div class="line ${isCompared ? { '-': 'minus', '+': 'plus' }[sign] ?? '' : ''}">${shownIn ? `<b class="c">${line ?? ''}</b>`
      : `<button tabindex="-1" data-do="comment" data-piece="${esc(id)}" data-row="${n}" title="Comment on this line">${line ?? ''}</button>`}${isCompared ? `<b>${sign === ' ' ? '' : sign}</b>` : ''}<span style="padding-left:${width + 2}ch;text-indent:-2ch">${html.slice(indent.length) || ' '}</span></div>${(byRow[n] ?? []).map(noteHtml).join('')}${!shownIn && ui.commenting[key] ? commentBox(key) : ''}`;
  };
  const isOpen = ui.whole[id] || shownIn ? () => true : openLines(piece, constants);
  const firstLine = piece.kind === 'imports' ? 0 : piece.rows.findIndex(({ line }) => line === piece.codeLine);
  const isShown = n => isOpen(n) || n === firstLine || byRow[n] || ui.commenting[`${id}@${n}`];
  const body = editing
    ? `<div class="editor"><textarea class="code" data-editor="${esc(id)}" rows="${Math.min(36, editing.text.split('\n').length + 1)}" spellcheck="false" aria-label="Code of ${esc(piece.name)}">${esc(editing.text)}</textarea>
       <textarea data-why="${esc(id)}" rows="1" placeholder="Why? (you can leave this empty)" aria-label="Why">${esc(editing.why)}</textarea>
       <div class="row"><button class="button go" data-do="save-edit" data-piece="${esc(id)}">Save edit</button><button class="button plain" data-do="cancel-edit" data-piece="${esc(id)}">Cancel</button></div></div>`
    : folded(piece.rows, isShown).map(({ kind, rows }) => (kind === 'hidden'
      ? `<div class="skip"><button data-do="whole" data-piece="${esc(id)}">Show ${plural(rows.length, 'line')} that did not change</button></div>` : rows.map(rowHtml).join(''))).join('');
  return `<div class="block ${isCompared ? 'signed' : ''}"><div class="where"><span>${esc(piece.file)}${piece.line && piece.status !== 'removed' ? `, line ${piece.codeLine}` : ''}</span>
    ${editing || shownIn || !isEditable(piece) ? '' : `<button data-do="edit" data-piece="${esc(id)}">Edit</button>`}${ui.whole[id] && !editing ? `<button data-do="less" data-piece="${esc(id)}">Show only the changes</button>` : ''}</div>${body}${loose.map(noteHtml).join('')}${!shownIn && ui.commenting[id] ? commentBox(id) : ''}</div>`;
};
const changeSinceHtml = ids => ids.filter(id => data.review.approved[id] && data.review.approved[id].hash !== data.pieces[id].hash)
  .map(id => `<div class="block"><div class="where"><span>What changed since you approved it</span></div>${diffHtml(data.review.approved[id].code, data.pieces[id].code)}</div>`).join('');

const titleOf = piece => (['file', 'test', 'imports'].includes(piece.kind) ? piece.file : piece.name);
const foldedHtml = (step, tag) => {
  const piece = data.pieces[step.id];
  return `<section class="card" id="${esc(step.id)}"><div class="done-row">${tag}<code>${esc(titleOf(piece))}</code><span class="quiet">${esc((piece.what ?? '').split(/(?<=\.) /)[0])}</span><button class="button plain" data-do="open" data-piece="${esc(step.id)}">Show</button></div></section>`;
};
const CHANGES = { new: 'New', moved: 'Moved', removed: 'Removed', changed: 'Changed' };
const nameOf = id => id.split('#').pop();
const isBusy = step => Boolean(ui.open[step.id]) || idsOf(step).some(id => ui.editing[id] || data.review.notes.some(note => note.piece === id && note.status === 'draft'));
const isWayOnly = step => idsOf(step).every(isUntouched);
/** Why a step needs no card of its own here: it did not change, or an earlier flow shows it. */
const asideOf = (page, step) => {
  if (isBusy(step)) return undefined;
  if (isWayOnly(step)) return 'Not changed, on the way';
  const home = homeOf(step.id);
  return home !== page && stateOf(idsOf(step)) !== 'changed' ? `In ${home.title}` : undefined;
};
/** Steps that need no card share one line when they follow each other. */
const stepsHtml = (page, example) => {
  const parts = [];
  page.steps.forEach(step => {
    const aside = asideOf(page, step);
    const last = parts[parts.length - 1];
    if (aside && last?.aside === aside) last.steps.push(step); else parts.push({ aside, steps: [step] });
  });
  return parts.map(({ aside, steps }) => (aside ? `<section class="card aside"><span class="tag">${esc(aside)}</span> ${steps.map(({ id }) => `<button class="link" id="${esc(id)}" data-do="open" data-piece="${esc(id)}">${esc(titleOf(data.pieces[id]))}</button>`).join('<span class="quiet">, </span>')}</section>`
    : cardHtml(page, steps[0], example))).join('');
};
const cardHtml = (page, step, example) => {
  const ids = idsOf(step);
  const piece = data.pieces[step.id];
  const state = stateOf(ids);
  const isWay = isWayOnly(step);
  if (!isWay && state === 'ok' && !isBusy(step)) return foldedHtml(step, '<span class="tag ok">Approved</span>');
  const found = example && findRun(example.steps, piece.file, piece.name);
  const run = found ?? (example && page.start.includes(step.id) ? { given: { input: example.input }, gave: example.answer, failed: example.refused, times: 1 } : undefined);
  const peek = ui.peek[step.id];
  const uses = piece.uses.filter(id => !page.steps.some(other => idsOf(other).includes(id)));
  return `<section class="card" id="${esc(step.id)}"><div class="head"><div class="row"><h3>${esc(titleOf(piece))}</h3>
      ${isWay ? '<span class="tag">Not changed</span>' : `<span class="tag">${CHANGES[piece.status] ?? 'Its constants changed'}</span>`}
      ${state === 'changed' ? '<span class="tag changed">Changed since you approved it</span>' : ''}${!isWay && state === 'ok' ? '<span class="tag ok">Approved</span>' : ''}
      ${example && piece.kind === 'function' && !run ? '<span class="tag">Not used in this example</span>' : ''}${run?.times > 1 ? `<span class="tag">Runs ${run.times} times</span>` : ''}</div>
      ${piece.movedFrom ? `<p class="quiet">It was in ${esc(piece.movedFrom)} before.${piece.rows.every(({ sign }) => sign === ' ') ? ' The code is the same.' : ''}</p>` : ''}
      ${piece.what ? `<p>${esc(piece.what)}</p>` : ''}${piece.look ? `<p class="look">${esc(piece.look)}</p>` : ''}</div>
    ${run ? `<div class="inout">${givenOf(run) === undefined ? '' : `<span>Gets</span><div>${valueHtml(givenOf(run))}</div>`}<span>${run.failed ? 'Refuses' : 'Returns'}</span><div>${run.failed ? esc(run.failed.message) : valueHtml(run.gave)}</div></div>` : ''}
    ${state === 'changed' ? changeSinceHtml(ids) : ''}${blockHtml(step.id, { constants: step.values.map(nameOf) })}
    ${step.values.length ? `<p class="where uses">Changed constants used here</p>${step.values.map(id => blockHtml(id)).join('')}` : ''}
    ${step.shared.length ? `<p class="where uses">Also uses, from earlier: ${step.shared.map(id => `<button class="link" data-do="find" data-piece="${esc(id)}">${esc(nameOf(id))}</button>`).join(', ')}</p>` : ''}
    ${uses.length ? `<p class="where uses">Also uses, not changed: ${uses.map(id => `<button class="link" data-do="peek" data-step="${esc(step.id)}" data-piece="${esc(id)}" aria-expanded="${peek === id}">${esc(nameOf(id))}</button>`).join(', ')}</p>${peek && data.pieces[peek] ? blockHtml(peek, { shownIn: step.id }) : ''}` : ''}
    <div class="actions row">${isWay ? '' : state === 'ok' ? `<button class="button" data-do="unapprove" data-ids="${esc(JSON.stringify(ids))}">Take approval back</button>`
    : `<button class="button go" data-do="approve" data-ids="${esc(JSON.stringify(ids))}">Looks good</button>`}<button class="button" data-do="comment" data-piece="${esc(step.id)}">Comment</button>${isEditable(piece) ? `<button class="button" data-do="edit" data-piece="${esc(step.id)}">Edit code</button>` : ''}${ui.open[step.id] ? `<button class="button plain" data-do="close" data-piece="${esc(step.id)}">Hide</button>` : ''}</div></section>`;
};
const typesHtml = page => {
  if (!page.types.length) return '';
  const fresh = ownTypes(page).filter(id => stateOf([id]) !== 'ok');
  const shown = ui.open[`types:${page.id}`] || page.types.some(id => ui.editing[id] || data.review.notes.some(note => note.piece === id && note.status === 'draft'));
  return `<section class="card" id="types"><div class="head"><div class="row"><h3>Data shapes</h3>${fresh.length ? '' : '<span class="tag ok">Approved</span>'}</div>
    <p class="quiet">${fresh.length ? `${plural(fresh.length, 'type')} changed here: ${fresh.map(id => esc(nameOf(id))).join(', ')}.` : 'Nothing left here.'}</p></div>
    ${shown ? page.types.filter(id => !fresh.length || fresh.includes(id)).map(id => `${changeSinceHtml([id])}${blockHtml(id)}`).join('') : ''}
    <div class="actions row">${fresh.length ? `<button class="button ${shown ? 'go' : ''}" data-do="approve" data-ids="${esc(JSON.stringify(fresh))}">These look good</button>` : ''}<button class="button ${shown || !fresh.length ? '' : 'go'}" data-do="${shown ? 'close' : 'open'}" data-piece="types:${esc(page.id)}">${shown ? 'Hide' : 'Show'} the types</button></div></section>`;
};

// ---------- pages ----------
const exampleHtml = (page, examples, chosen) => {
  if (!examples.length) return '';
  const example = examples[chosen];
  const steps = pathHtml(example.steps, stepsOf(page));
  return `<section class="example"><h2>A recorded example</h2>
    <div class="row">${examples.map(({ title }, n) => `<button class="button" data-do="example" data-n="${n}" aria-pressed="${n === chosen}">${esc(title)}</button>`).join('')}</div>
    <dl class="talk">${example.situation ? `<dt>Situation</dt><dd>${esc(example.situation)}</dd>` : ''}<dt>Input</dt><dd>${valueHtml(example.input)}</dd>
      ${steps ? `<dt>What runs</dt><dd><ul class="path">${steps}</ul></dd>` : ''}
      <dt>Result</dt><dd>${example.refused ? `Refused: ${esc(example.refused.message)}` : valueHtml(example.answer)}</dd></dl></section>`;
};
const flowPage = page => {
  const { examples = [] } = runs[page.id] ?? {};
  const chosen = Math.min(ui.example[page.id] ?? 0, Math.max(0, examples.length - 1));
  const cards = ownCards(page).filter(ids => stateOf(ids) !== 'ok');
  const shared = page.steps.filter(step => !idsOf(step).every(isUntouched) && homeOf(step.id) !== page).length;
  const next = data.pages[data.pages.indexOf(page) + 1];
  const whole = data.review.notes.filter(note => note.piece === null && note.page === page.id);
  const key = `page:${page.id}`;
  const isRest = page.group === REST;
  return `<header><h1>${esc(page.title)}</h1>${page.list ? '' : `<p class="quiet">${cards.length ? `${plural(cards.length, 'piece')} left to review.` : 'Everything here is approved.'}${shared ? ` ${shared} more are shared with earlier flows and folded below.` : ''}</p>`}
      ${page.about ? `<p class="agent">${esc(page.about)}</p>` : ''}
      <div class="row"><button class="button" data-do="comment-page">Comment on the whole ${isRest ? 'page' : 'flow'}</button>
        ${['tests', 'files', 'imports'].includes(page.id) && cards.length > 1 ? `<button class="button" data-do="approve" data-ids="${esc(JSON.stringify(cards.flat()))}">All ${cards.length} look good</button>` : ''}</div>
      <div class="whole">${whole.map(noteHtml).join('')}${ui.commenting[key] ? commentBox(key) : ''}</div></header>
    ${exampleHtml(page, examples, chosen)}
    ${page.list ? `<ul class="files">${page.list.map(({ file, why }) => `<li><code>${esc(file)}</code> <span class="quiet">${esc(why)}</span></li>`).join('')}</ul>` : `<h2>${isRest ? 'The changes' : 'The code, in the order it is used'}</h2>`}
    ${stepsHtml(page, examples[chosen])}${typesHtml(page)}
    ${next ? `<div class="row"><button class="button ${cards.length ? '' : 'go'}" data-do="page" data-page="${esc(next.id)}">Next: ${esc(next.title)}</button></div>` : ''}`;
};
const changesPage = () => {
  const batch = lastBatch();
  return `<header><h1>What Claude changed</h1><p class="agent">${esc(batch.summary)}</p></header>
    <h2>Your notes</h2><div class="whole">${data.review.notes.filter(note => note.batch === batch.id).map(note => `<p class="where">${esc(note.name)}</p>${noteHtml(note)}`).join('')}</div>
    <h2>${batch.changed.length ? `${plural(batch.changed.length, 'changed piece')} of code` : 'No code was changed'}</h2>
    ${batch.changed.map(({ piece, name, file, before, after }) => {
    const isHere = Boolean(homeOfKnown(piece));
    const isOk = isHere && stateOf([piece]) === 'ok';
    return `<section class="card"><div class="head"><div class="row"><h3>${esc(name)}</h3>${before ? '' : '<span class="tag">New</span>'}${after ? '' : '<span class="tag changed">Removed</span>'}${isOk ? '<span class="tag ok">Approved</span>' : ''}</div><p class="where">${esc(file)}</p></div>
        <div class="block">${diffHtml(before, after)}</div>
        ${isHere ? `<div class="actions row">${isOk ? '' : `<button class="button go" data-do="approve" data-ids="${esc(JSON.stringify([piece]))}">Looks good</button>`}<button class="button" data-do="find" data-piece="${esc(piece)}">Open in its flow</button></div>` : ''}</section>`;
  }).join('')}`;
};
const homeOfKnown = id => (data.pieces[id] ? homeOf(id) : undefined);

const drawFlows = () => {
  const page = currentPage();
  const groups = [...new Set(data.pages.map(({ group }) => group))];
  const all = data.pages.flatMap(ownCards);
  const label = item => { const left = leftOn(item); return item.list ? `<span>${item.list.length}</span>` : left ? `<span>${left} left</span>` : '<span class="all">Done</span>'; };
  const changes = lastBatch()?.status === 'done';
  const current = isIt => (isIt ? 'aria-current="page"' : '');
  $('#flows').innerHTML = `<select aria-label="Flow">${changes ? `<option value="changes" ${page.id === 'changes' ? 'selected' : ''}>What Claude changed</option>` : ''}${data.pages.map(item => `<option value="${esc(item.id)}" ${item.id === page.id ? 'selected' : ''}>${esc(item.title)}${item.list ? '' : `, ${leftOn(item) || 'none'} left`}</option>`).join('')}</select>
    <h1>${esc(data.title)}</h1><p class="total">${all.filter(ids => stateOf(ids) === 'ok').length} of ${all.length} approved</p><p class="total">Compared with ${esc(data.base)}</p>
    ${changes ? `<a href="#changes" ${current(page.id === 'changes')}>What Claude changed</a>` : ''}
    ${groups.map(group => `<h2>${esc(group)}</h2>${data.pages.filter(item => item.group === group).map(item => `<a href="#${esc(item.id)}" ${current(item.id === page.id)}>${esc(item.title)}${label(item)}</a>`).join('')}`).join('')}`;
};
const drawSend = () => {
  const drafts = data.review.notes.filter(note => note.status === 'draft');
  const waiting = data.review.notes.filter(note => note.status === 'sent');
  const edits = drafts.filter(note => note.kind === 'edit').length;
  const parts = [drafts.length - edits && plural(drafts.length - edits, 'comment'), edits && plural(edits, 'edit')].filter(Boolean).join(' and ');
  const hint = seen.listening ? '' : ' Claude is not listening right now: after sending, type "apply my review" in the chat.';
  $('#send').innerHTML = `<span>${waiting.length ? `Claude is working on ${plural(waiting.length, 'note')}. The page updates by itself.` : ''}
    ${parts ? `${parts} ready to send.${waiting.length ? '' : hint}` : ''}${!parts && !waiting.length ? 'Comment on any line, or edit the code. Nothing changes until you send it.' : ''}</span>
    ${parts ? '<button class="button go" data-do="send">Send to Claude</button>' : ''}`;
};
const draw = () => {
  const active = document.activeElement;
  const spot = active?.dataset && (active.dataset.key ?? active.dataset.editor ?? active.dataset.why) && { selector: ['key', 'editor', 'why'].filter(name => active.dataset[name]).map(name => `[data-${name}="${CSS.escape(active.dataset[name])}"]`)[0], from: active.selectionStart, to: active.selectionEnd };
  const page = currentPage();
  const opened = new Set([...document.querySelectorAll('main details[open]')].map(item => item.querySelector('summary').textContent));
  document.title = `${data.title} review`;
  $('#page').innerHTML = !page ? '<p>Nothing differs from the base branch any more.</p>' : page.id === 'changes' ? changesPage() : flowPage(page);
  document.querySelectorAll('main details').forEach(item => { if (opened.has(item.querySelector('summary').textContent)) item.open = true; });
  if (spot) { const box = document.querySelector(`textarea${spot.selector}`); box?.focus({ preventScroll: true }); box?.setSelectionRange(spot.from, spot.to); }
  if (page) drawFlows();
  drawSend();
};
const goTo = id => {
  const card = document.getElementById(id);
  if (!card) return false;
  card.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  card.classList.remove('flash');
  requestAnimationFrame(() => card.classList.add('flash'));
  return true;
};
const showPage = async () => {
  const page = currentPage();
  if (page && page.id !== 'changes' && !runs[page.id]) runs[page.id] = await get(`/api/runs?flow=${encodeURIComponent(page.id)}`);
  draw();
};

// ---------- clicks ----------
const isDirty = id => ui.editing[id] && ui.editing[id].text !== data.pieces[id].code;
const openComment = (key, note) => {
  ui.commenting[key] ??= { text: note?.text ?? '', note: note?.id };
  draw();
  document.querySelector(`textarea[data-key="${CSS.escape(key)}"]`)?.focus();
};
/** Gets the code of an unchanged piece, which the page does not have until it is opened. */
const fetched = async id => { if (!data.pieces[id] || data.pieces[id].isBrief) data.pieces[id] = await get(`/api/piece?id=${encodeURIComponent(id)}`); };
const peekAt = async (step, piece) => {
  if (ui.peek[step] === piece) delete ui.peek[step];
  else {
    await fetched(piece);
    ui.peek[step] = piece;
  }
  draw();
};
const doing = {
  page: ({ page }) => { location.hash = page; },
  example: ({ n }) => { ui.example[currentPage().id] = Number(n); draw(); },
  open: async ({ piece }) => { if (!piece.startsWith('types:')) await fetched(piece); ui.open[piece] = true; draw(); },
  close: ({ piece }) => { delete ui.open[piece]; draw(); },
  whole: ({ piece }) => { ui.whole[piece] = true; draw(); },
  less: ({ piece }) => { delete ui.whole[piece]; draw(); },
  peek: ({ step, piece }) => peekAt(step, piece),
  approve: async ({ ids }) => {
    const list = JSON.parse(ids);
    if (list.some(isDirty)) return tell('You have an unsaved edit here. Save or cancel it first.');
    await post('approve', { ids: list.filter(id => !isUntouched(id)), ok: true });
    list.forEach(id => { delete ui.open[id]; });
    return draw();
  },
  unapprove: async ({ ids }) => { await post('approve', { ids: JSON.parse(ids), ok: false }); draw(); },
  comment: ({ piece, row }) => { if (row === undefined) ui.open[piece] = true; openComment(row === undefined ? piece : `${piece}@${row}`); },
  'comment-page': () => openComment(`page:${currentPage().id}`),
  'comment-again': ({ note: id }) => {
    const note = data.review.notes.find(item => item.id === id);
    const row = note.piece !== null && Number.isInteger(note.row) ? placeOf(note, data.pieces[note.piece]) : -1;
    openComment(note.piece === null ? `page:${note.page}` : row >= 0 ? `${note.piece}@${row}` : note.piece, note);
  },
  'cancel-comment': ({ key }) => { delete ui.commenting[key]; draw(); },
  'save-comment': async ({ key }) => {
    const { text, note } = ui.commenting[key];
    if (!text.trim()) return tell('Write the comment first.');
    const isPage = key.startsWith('page:');
    const [, piece, row] = isPage ? [] : key.match(/^(.*?)(?:@(\d+))?$/s);
    await post('note', { id: note, kind: 'comment', page: currentPage().id, piece: isPage ? null : piece, text, row: row === undefined ? undefined : Number(row) });
    delete ui.commenting[key];
    return draw();
  },
  edit: ({ piece }) => {
    const draft = data.review.notes.find(note => note.piece === piece && note.kind === 'edit' && note.status === 'draft');
    ui.editing[piece] ??= { text: draft?.after ?? data.pieces[piece].code, why: draft?.text ?? '', note: draft?.id };
    draw();
    document.querySelector(`textarea[data-editor="${CSS.escape(piece)}"]`)?.focus();
  },
  'cancel-edit': ({ piece }) => { delete ui.editing[piece]; draw(); },
  'save-edit': async ({ piece }) => {
    const { text, why, note } = ui.editing[piece];
    if (text === data.pieces[piece].code) return tell('The code is the same as before. Change something, or press Cancel.');
    await post('note', { id: note, kind: 'edit', page: currentPage().id, piece, text: why, after: text });
    delete ui.editing[piece];
    return draw();
  },
  discard: async ({ note }) => { await post('discard', { id: note }); draw(); },
  send: async () => {
    if (Object.keys(ui.editing).length || Object.keys(ui.commenting).length) return tell('You have an unsaved comment or edit. Save or cancel it first.');
    await post('send');
    return draw();
  },
  find: async ({ piece }) => {
    await fetched(piece);
    const page = homeOf(piece);
    const step = page.steps.find(item => idsOf(item).includes(piece));
    ui.open[step ? step.id : `types:${page.id}`] = true;
    const goal = step ? step.id : 'types';
    if (page === currentPage()) { draw(); goTo(goal); return; }
    ui.goal = goal;
    location.hash = page.id;
  }
};
/** A name in the code: to its card on this page, to its own flow, or open here when it did not change. */
const follow = async (id, step) => {
  const page = currentPage();
  const here = page.steps?.find(item => idsOf(item).includes(id));
  if (here) { if (asideOf(page, here)) await doing.open({ piece: here.id }); return goTo(here.id); }
  if (homeOfKnown(id)) return doing.find({ piece: id });
  return step && peekAt(step, id);
};
document.addEventListener('click', async event => {
  const target = event.target.closest('[data-do], [data-go]');
  if (!target) return;
  try {
    if (target.dataset.go) await follow(target.dataset.go, target.closest('.card')?.id);
    else await doing[target.dataset.do](target.dataset);
  } catch (error) { tell(error.message); }
});
document.addEventListener('input', ({ target }) => {
  if (target.dataset.key) ui.commenting[target.dataset.key].text = target.value;
  if (target.dataset.editor) ui.editing[target.dataset.editor].text = target.value;
  if (target.dataset.why) ui.editing[target.dataset.why].why = target.value;
});
document.addEventListener('change', ({ target }) => { if (target.matches('nav select')) location.hash = target.value; });
document.addEventListener('keydown', event => {
  if (event.key !== 'Tab' || !event.target.dataset?.editor || event.shiftKey) return;
  event.preventDefault();
  event.target.setRangeText('  ', event.target.selectionStart, event.target.selectionEnd, 'end');
  event.target.dispatchEvent(new Event('input', { bubbles: true }));
});
window.addEventListener('beforeunload', event => { if (Object.keys(ui.editing).length || Object.keys(ui.commenting).length) event.preventDefault(); });
window.addEventListener('hashchange', async () => {
  try { await showPage(); } catch (error) { tell(error.message); }
  if (ui.goal) { goTo(ui.goal); delete ui.goal; } else window.scrollTo(0, 0);
});

// ---------- keeping up with the code ----------
const load = async status => {
  data = prepare(await get('/api/code'));
  if (status.runs !== seen.runs) runs = {};
  // Unsaved work on a piece that is gone has nowhere to be shown.
  Object.keys(ui.editing).filter(id => !data.pieces[id]).forEach(id => { delete ui.editing[id]; tell('A piece you were editing is gone from the code.'); });
  ui.peek = {};
  const isOpen = id => ui.open[id] || ui.editing[id] || data.review.notes.some(note => note.piece === id && note.status === 'draft');
  await Promise.all(Object.keys(data.pieces).filter(id => data.pieces[id].isBrief && isOpen(id)).map(fetched));
  seen = status;
  await showPage();
};
const watch = async () => {
  try {
    const now = await get('/api/status');
    if (now.wrongBranch) {
      if (seen.wrongBranch !== now.wrongBranch) $('#page').innerHTML = `<p>The repository is on <code>${esc(now.wrongBranch)}</code> now, and this review is about another branch. Switch back and the page goes on by itself. Your approvals and notes are kept.</p>`;
      seen = now;
    } else if (!data || seen.wrongBranch || now.code !== seen.code || now.runs !== seen.runs) await load(now);
    else {
      const isNew = now.review !== seen.review;
      const wasListening = seen.listening;
      if (isNew) data.review = await get('/api/review');
      seen = now;
      if (isNew) draw(); else if (wasListening !== now.listening) drawSend();
    }
  } catch (error) { tell(error instanceof TypeError ? 'The review server does not answer. Ask Claude to start it again.' : error.message); }
  setTimeout(watch, 2500);
};
watch();
