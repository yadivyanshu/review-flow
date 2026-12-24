/*
 * The review page's commands:
 *
 *   node review.js prepare [--base origin/master] [--only src/orders ...]   in the repository: what changed, and where the review is kept
 *   node review.js check <review folder>                                    is flows.json right, and what is still missing
 *   node review.js serve <review folder>                                    the page
 *   node review.js wait <review folder>                                     ends when "Send to Claude" is pressed, and prints the notes
 *   node review.js answer <review folder> <answers.json>                    answers the notes and shows on the page what changed
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const { openRepository } = require('./repository');
const { buildPages } = require('./pages');

const HOME = process.env.REVIEW_HOME || path.join(os.homedir(), '.review-flow');
const FIRST_PORT = 4030;
const [command, ...rest] = process.argv.slice(2);
const sleep = time => new Promise(resolve => { setTimeout(resolve, time); });
const stop = message => { console.error(message); process.exit(1); };
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { return stop(`${file} could not be read: ${error.message}`); } };
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const self = path.join(__dirname, 'review.js');
const folderGiven = () => { const folder = rest[0] && path.resolve(rest[0]); return folder && fs.existsSync(path.join(folder, 'setup.json')) ? folder : stop('Give the review folder that "prepare" printed.'); };

const canListen = (port, host) => new Promise(resolve => {
  const server = net.createServer().once('error', ({ code }) => resolve(code !== 'EADDRINUSE')).once('listening', () => server.close(() => resolve(true)));
  server.listen(port, host);
});
/** Another program may listen on every address of the computer, not only on the one the page uses. */
const isFree = async port => await canListen(port, '127.0.0.1') && canListen(port, '::');
/** Tells whether the program on this port is the page of this very review. */
const isPageOf = async (folder, port) => {
  const status = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(3000) }).then(response => response.json()).catch(() => ({}));
  return Boolean(status.folder) && fs.realpathSync(status.folder) === fs.realpathSync(folder);
};
const freePort = async () => {
  const taken = fs.existsSync(HOME) ? fs.readdirSync(HOME).map(name => path.join(HOME, name, 'setup.json')).filter(file => fs.existsSync(file)).map(file => readJson(file).port) : [];
  for (let port = FIRST_PORT; port < FIRST_PORT + 200; port += 1) if (!taken.includes(port) && await isFree(port)) return port;
  return stop('No free port found.');
};

const linesOf = ({ status, before = '', code }) => {
  const { differences } = require('./differences');
  const lines = differences(status === 'new' ? '' : before, code);
  return `+${lines.filter(([sign]) => sign === '+').length} -${lines.filter(([sign]) => sign === '-').length}`;
};

const prepare = async () => {
  const valuesOf = name => rest.flatMap((value, n) => (rest[n - 1] === name ? [value] : []));
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1e9 }).trim();
  const tried = (...args) => { try { return git(...args); } catch { return ''; } };
  const repo = tried('rev-parse', '--show-toplevel') || stop('This folder is not in a git repository. Run it inside the repository to review.');
  const base = valuesOf('--base')[0] ?? [tried('symbolic-ref', '--short', 'refs/remotes/origin/HEAD'), 'origin/main', 'origin/master', 'main', 'master'].find(name => name && tried('rev-parse', '--verify', name));
  if (!base || !tried('rev-parse', '--verify', `${base}^{commit}`)) stop(`There is no "${base ?? 'main'}" to compare with. Name the branch or commit: --base <name>`);

  const name = tried('rev-parse', '--abbrev-ref', 'HEAD');
  const branch = name === 'HEAD' ? git('rev-parse', '--short', 'HEAD') : name;
  const only = valuesOf('--only').map(place => path.relative(repo, path.resolve(place)));
  const folder = path.join(HOME, `${path.basename(repo)}--${branch.replace(/[^\w.-]+/g, '-')}`);
  const known = fs.existsSync(path.join(folder, 'setup.json')) ? readJson(path.join(folder, 'setup.json')) : undefined;
  if (known && known.repo !== repo) stop(`${folder} already holds the review of another copy of this repository: ${known.repo}. Rename that folder first.`);

  const repository = openRepository({ repo, base, branch, only });
  const { pieces, notShown, from } = repository.read();
  const changed = [...pieces.values()].filter(repository.isChanged);
  if (!changed.length) stop(`Nothing changed on ${branch} compared with ${base}. For work that is already merged, give the commit before it: --base <commit>`);
  const port = known && (await isFree(known.port) || await isPageOf(folder, known.port)) ? known.port : await freePort();
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'setup.json'), JSON.stringify({ repo, branch, base, port, only }, null, 1));

  const me = tried('config', 'user.email');
  const authors = {};
  let author;
  tried('log', '--no-merges', '--format=%x00%ae', '--name-only', `${from}..HEAD`).split('\n').filter(Boolean).forEach(line => {
    if (line.startsWith('\0')) author = line.slice(1); else (authors[line] ??= new Set()).add(author);
  });
  const uncommitted = new Set(tried('status', '--porcelain', '-uall').split('\n').map(line => line.slice(line.indexOf(' ', 1) + 1).trim()));
  const files = [...new Set(changed.map(({ file }) => file))].sort();
  const others = !me ? [] : files.filter(file => authors[file] && !authors[file].has(me) && !uncommitted.has(file));

  const list = files.flatMap(file => [`${file}${others.includes(file) ? '   (no commit of yours)' : ''}`,
    ...changed.filter(piece => piece.file === file).map(piece => `  ${piece.status.padEnd(8)}${linesOf(piece).padEnd(10)}${piece.kind.padEnd(9)}${piece.id === file ? '(whole file)' : piece.id}${piece.movedFrom ? `   from ${piece.movedFrom}` : ''}`)]);
  const isFunction = id => pieces.get(id).kind === 'function';
  const entries = repository.entryPoints().filter(({ id, reaches }) => reaches.some(other => other !== id) || isFunction(id));
  // Many routes often lead to the same change; they are named together.
  const alike = [...entries.reduce((groups, entry) => {
    const others = entry.reaches.filter(other => other !== entry.id);
    const key = others.length ? others.sort().join() : entry.id;
    return groups.set(key, [...(groups.get(key) ?? []), { id: entry.id, others }]);
  }, new Map()).values()];
  const waysIn = alike.map(([{ id, others }, ...same]) => {
    const functions = others.filter(isFunction).map(other => other.split('#').pop());
    const more = others.length - functions.length;
    const parts = [functions.length && `${plural(functions.length, 'changed function')}: ${functions.slice(0, 10).join(', ')}${functions.length > 10 ? ', …' : ''}`, more && `${more} ${more === 1 ? 'constant or type' : 'constants or types'}`].filter(Boolean);
    return [`${id}${repository.isChanged(pieces.get(id)) ? '   (changed itself)' : ''}`, ...(parts.length ? [`    leads to ${parts.join('; and ')}`] : []),
      ...(same.length ? [`    the same from ${plural(same.length, 'other')}: ${same.slice(0, 4).map(other => other.id).join(', ')}${same.length > 4 ? ', …' : ''}`] : [])].join('\n');
  });
  const byChoice = notShown.filter(({ file }) => !repository.isIn(file));
  const sections = [
    ['CHANGED PIECES', list, 110],
    ['ENTRY POINTS: nothing else calls these, and they lead to a change', waysIn, 25],
    ['NOT SHOWN ON THE PAGE', [...(byChoice.length ? [`${plural(byChoice.length, 'file')} left out by --only`] : []),
      ...notShown.filter(({ file }) => repository.isIn(file)).map(({ file, why }) => `${file}   ${why}`)], 20]
  ].filter(([, lines]) => lines.length);
  const full = path.join(folder, 'changes.txt');
  fs.writeFileSync(full, sections.map(([title, lines]) => `${title}\n${lines.join('\n')}\n`).join('\n'));

  const count = state => changed.filter(({ status }) => status === state).length;
  console.log([
    `Review folder: ${folder}${known ? '   (this review exists already; its approvals and notes are kept)' : ''}`, `Repository: ${repo}`, `Branch: ${branch}, compared with ${base} (${from.slice(0, 8)}), uncommitted changes included`,
    `${plural(files.length, 'file')}, ${plural(changed.length, 'changed piece')}: ${['new', 'changed', 'moved', 'removed'].map(state => `${count(state)} ${state}`).join(', ')}`,
    ...(repository.ts ? [] : ['TypeScript was not found, so files are shown whole and nothing is followed. Run the install in the repository, or set REVIEW_TYPESCRIPT.']),
    ...(others.length ? [`${plural(others.length, 'file')} of ${files.length} have no commit by ${me}.`] : []), '',
    ...sections.flatMap(([title, lines, most]) => [title, ...lines.slice(0, most), ...(lines.length > most ? [`… ${lines.length - most} more in ${full}`] : []), '']),
    'COMMANDS', `check:   node ${self} check ${folder}`, `serve:   node ${self} serve ${folder}   (http://localhost:${port})`, `wait:    node ${self} wait ${folder}`,
    `answer:  node ${self} answer ${folder} ${path.join(folder, 'answers.json')}`,
    `Entry for .claude/launch.json: ${JSON.stringify({ name: `review-${path.basename(folder)}`, runtimeExecutable: 'node', runtimeArgs: [self, 'serve', folder], port })}`
  ].join('\n'));
};

const check = () => {
  const folder = folderGiven();
  const setup = readJson(path.join(folder, 'setup.json'));
  const review = readJson(path.join(folder, 'flows.json'));
  const repository = openRepository(setup);
  if (repository.currentBranch() !== setup.branch) stop(`The repository is on ${repository.currentBranch()}; this review is about ${setup.branch}.`);
  const { pieces } = repository.read();
  const { flows = [], explain = {} } = review;
  const problems = [];
  const alike = id => [...pieces.keys()].filter(other => other.split('#').pop() === id.split('#').pop()).slice(0, 3);
  const mustExist = (id, where) => { if (!pieces.has(id)) problems.push(`${where}: there is no ${id}${alike(id).length ? `\n    did you mean ${alike(id).join(' or ')}?` : ''}`); };
  flows.forEach(({ id, title, start = [], also = [] }, n) => {
    if (!/^[a-z0-9-]+$/.test(id ?? '')) problems.push(`flow ${n + 1}: "id" must be small letters, digits and dashes`);
    if (flows.findIndex(other => other.id === id) !== n) problems.push(`flow ${id}: this id is used twice`);
    if (!title) problems.push(`flow ${id}: "title" is missing`);
    if (!start.length && !also.length) problems.push(`flow ${id}: "start" is empty`);
    [...start, ...also].forEach(piece => mustExist(piece, `flow ${id}`));
  });
  Object.entries(explain).forEach(([id, words]) => { mustExist(id, 'explain'); if (typeof words?.what !== 'string') problems.push(`explain ${id}: needs { "what": "…", "look": "…" }`); });
  if (problems.length) stop(`flows.json has ${plural(problems.length, 'problem')}:\n${problems.join('\n')}`);

  const { pages, pieces: shown } = buildPages(repository, review);
  const isNew = id => shown[id].status !== 'same';
  const earlier = new Set();
  pages.filter(({ id }) => flows.some(flow => flow.id === id)).forEach(({ id, steps, types }) => {
    const functions = steps.map(step => step.id).filter(isNew);
    const constants = steps.flatMap(({ values }) => values);
    const all = [...functions, ...constants, ...types];
    const own = all.filter(piece => !earlier.has(piece));
    const ofKind = kind => own.filter(piece => shown[piece].kind === kind).length;
    const counts = [[ofKind('function'), 'function'], [ofKind('value'), 'constant'], [ofKind('type'), 'type']];
    const others = own.length - counts.reduce((sum, [count]) => sum + count, 0);
    const left = [...counts, [others, 'other']].filter(([count]) => count).map(([count, word]) => plural(count, word)).join(', ');
    const folded = all.length - own.length;
    console.log(`${id}: ${left || 'nothing left'} to review here${folded ? `; ${folded} folded, from earlier flows` : ''}; ${steps.filter(step => !isNew(step.id)).length} unchanged on the way`);
    if (!all.length) console.log('    Nothing changed here. Pick another start, or drop this flow.');
    all.forEach(piece => earlier.add(piece));
  });
  const listed = (title, ids) => ids.length && console.log(`\n${title} (${ids.length}):\n${ids.slice(0, 60).map(id => `  ${id}`).join('\n')}${ids.length > 60 ? `\n  … and ${ids.length - 60} more` : ''}`);
  const code = Object.values(shown).filter(({ status, kind }) => status !== 'same' && ['function', 'value'].includes(kind));
  listed('In no flow, so shown under "Everything else"', (pages.find(({ id }) => id === 'other-code')?.steps ?? []).map(({ id }) => id));
  listed('No explanation yet', code.filter(({ id, kind, status }) => kind === 'function' && status !== 'removed' && !explain[id]).map(({ id }) => id));
  console.log('\nflows.json is right.');
};

const wait = async () => {
  const folder = folderGiven();
  const at = name => path.join(folder, name);
  const heardAt = () => fs.statSync(at('.listening'), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const last = heardAt();
  if (!fs.existsSync(at('outbox.json')) && Date.now() - last < 4000) {
    await sleep(4000);
    if (heardAt() !== last) stop('Another chat is already waiting for this review. Only one can.');
  }
  while (!fs.existsSync(at('outbox.json'))) { fs.writeFileSync(at('.listening'), ''); await sleep(1500); }
  const text = fs.readFileSync(at('outbox.json'), 'utf8');
  fs.renameSync(at('outbox.json'), at(`sent-${new Date().toISOString().replace(/[:.]/g, '-')}.json`));
  console.log(`${text}\n\nThe person pressed "Send to Claude". Apply the notes to the code as the review-flow skill says, run the project's checks, then write ${at('answers.json')}:
{ "batch": "${JSON.parse(text).batches.slice(-1)[0]}", "summary": "…", "replies": [{ "note": "<note id>", "status": "done" or "answered", "text": "…" }] }
and run:  node ${self} answer ${folder} ${at('answers.json')}
Then wait again:  node ${self} wait ${folder}`);
};

const answer = async () => {
  const folder = folderGiven();
  const { port } = readJson(path.join(folder, 'setup.json'));
  const body = JSON.stringify(readJson(path.resolve(rest[1] ?? stop('Give the file with the answers.'))));
  if (!await isPageOf(folder, port)) stop('The review page is not running. Start it with "serve", then answer again.');
  const response = await fetch(`http://127.0.0.1:${port}/api/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Review': 'yes' }, body });
  const result = await response.json();
  if (!response.ok) stop(result.error);
  const { changed } = result.review.batches.find(({ id }) => id === JSON.parse(body).batch);
  console.log(`Answered. The page shows ${plural(changed.length, 'changed piece')}:\n${changed.map(({ piece }) => `  ${piece}`).join('\n')}`);
};

const serve = async () => {
  const folder = folderGiven();
  const { port } = readJson(path.join(folder, 'setup.json'));
  if (await isPageOf(folder, port)) stop(`The page is already open at http://localhost:${port}`);
  if (!await isFree(port)) stop(`Port ${port} is used by another program. Run "prepare" again with the same options: it picks another port and keeps the review.`);
  require('./server').serve(folder);
};

const commands = { prepare, check, wait, answer, serve };
if (!commands[command]) stop(fs.readFileSync(self, 'utf8').match(/\/\*([\s\S]*?)\*\//)[1].replace(/^ \* ?/gm, ''));
Promise.resolve(commands[command]()).catch(error => stop(error.stack));
