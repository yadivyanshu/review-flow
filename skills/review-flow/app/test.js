/*
 * Tests of the review page's own code, on a small repository made for each run.   node --test test.js
 * They need TypeScript: from REVIEW_TYPESCRIPT, or found the same way as in a real review.
 */
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-flow-')));
const repo = path.join(root, 'shop');
const home = path.join(root, 'reviews');
const CLI = path.join(__dirname, 'review.js');
const env = { ...process.env, REVIEW_HOME: home };
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' });
const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
const cli = (...args) => execFileSync('node', [CLI, ...args], { encoding: 'utf8', cwd: repo, env, timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
const failing = (...args) => { try { cli(...args); } catch (error) { return `${error.stdout}${error.stderr}`; } throw new Error('It should have failed.'); };

const MONEY = `const DIGITS = 2;

/** Rounds to cents. */
export const round = (value: number) => Number(value.toFixed(DIGITS));

export const totalOf = (items: { price: number }[]) => {
  const sum = items.reduce((total, { price }) => total + price, 0);

  return round(sum);
};
`;
const MONEY_NOW = `import { Discount } from './discount';

const DIGITS = 2;
const LARGEST_DISCOUNT = 50;

/** Rounds to cents. */
export const round = (value: number) => Number(value.toFixed(DIGITS));

const discounted = (sum: number, discount?: Discount) => sum * (1 - Math.min(discount?.percent ?? 0, LARGEST_DISCOUNT) / 100);

export const totalOf = (items: { price: number }[], discount?: Discount) => {
  const sum = items.reduce((total, { price }) => total + price, 0);

  return round(discounted(sum, discount));
};

export const shorten = (text: string) => text.slice(0, 10);
`;
const FLOWS = {
  title: 'Discounts',
  flows: [{ id: 'create-order', title: 'Create an order', group: 'Orders', about: 'A shopper places an order.', start: ['src/routes/orders.ts#POST /orders'] }],
  explain: {
    'src/lib/money.ts#totalOf': { what: 'Adds the prices up.', look: 'Is 50 percent the right limit?' },
    'src/lib/money.ts#discounted': { what: 'Takes the discount off.' }
  }
};

before(() => {
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'master');
  write('tsconfig.json', '{ "compilerOptions": { "module": "commonjs", "target": "ES2020", "baseUrl": ".", "strict": true } }');
  write('src/lib/money.ts', MONEY);
  write('src/lib/old.ts', 'export const unusedHelper = () => 1;\n\nexport const shorten = (text: string) => text.slice(0, 10);\n');
  write('src/lib/other.ts', 'export const discounted = () => \'not this one\';\n');
  write('src/services/orders.ts', `import * as money from '../lib/money';

const store: Record<string, { total: number }> = {};

export const orders = {
  create: async (id: string, items: { price: number }[]) => {
    store[id] = { total: money.totalOf(items) };

    return store[id];
  }
};

export const findOrder = async (id: string) => store[id];
`);
  write('src/services/index.ts', 'export * from \'./orders\';\n');
  write('src/routes/orders.ts', `import { orders, findOrder } from 'src/services';

type Handler = (request: { id: string; items: { price: number }[] }) => Promise<unknown>;
const handlers: Record<string, Handler> = {};
const router = { post: (path: string, handler: Handler) => { handlers[path] = handler; }, get: (path: string, handler: Handler) => { handlers[path] = handler; } };

router.post('/orders', async ({ id, items }) => orders.create(id, items));
router.get('/orders/:id', async ({ id }) => findOrder(id));
const table = { route: (path: string) => ({ get: (_handler: Handler) => table, post: (_handler: Handler) => path }) };
table
  .route('/baskets')
  .get(async () => null);

export default router;
`);
  write('README.md', '# Shop\n\nSells things.\n');
  git('add', '.');
  git('commit', '-qm', 'start');
  git('checkout', '-qb', 'discounts');
  write('src/lib/money.ts', MONEY_NOW);
  write('src/lib/discount.ts', 'export interface Discount {\n  percent: number;\n}\n');
  fs.rmSync(path.join(repo, 'src/lib/old.ts'));
  git('add', '.');
  git('commit', '-qm', 'discounts');
  write('README.md', '# Shop\n\nSells things, with discounts.\n');
  write('src/test/money.test.ts', 'describe(\'totalOf\', () => {});\n');
  write('config/limits.yml', 'largest: 50\n');
  write('package-lock.json', '{}\n');
  write('.claude/launch.json', '{}\n');
});
after(() => { servers.forEach(server => server.kill()); fs.rmSync(root, { recursive: true, force: true }); });

const servers = [];
const { openRepository } = require('./repository');
const { buildPages } = require('./pages');
const opened = () => openRepository({ repo, base: 'master', branch: 'discounts' });

test('a change is split into pieces, each new, changed, moved, removed or the same', () => {
  const { pieces } = opened().read();
  const status = id => pieces.get(id)?.status;

  assert.equal(status('src/lib/money.ts#totalOf'), 'changed');
  assert.equal(status('src/lib/money.ts#discounted'), 'new');
  assert.equal(status('src/lib/money.ts#LARGEST_DISCOUNT'), 'new');
  assert.equal(status('src/lib/money.ts#round'), 'same');
  assert.equal(status('src/lib/money.ts#shorten'), 'moved');
  assert.equal(pieces.get('src/lib/money.ts#shorten').movedFrom, 'src/lib/old.ts');
  assert.equal(status('src/lib/old.ts#unusedHelper'), 'removed');
  assert.equal(status('src/lib/discount.ts#Discount'), 'new');
  assert.equal(status('src/services/orders.ts#orders'), 'same');
  assert.equal(status('README.md'), 'changed');
  assert.equal(status('src/test/money.test.ts'), 'new');
  assert.equal(status('config/limits.yml'), 'new');
  assert.equal(pieces.get('src/routes/orders.ts#POST /orders').kind, 'function');
  assert.ok(pieces.has('src/routes/orders.ts#GET /baskets'), 'a route written over several lines has its own name');
});

test('the entry that starts the page is not part of the review', () => {
  const { pieces, notShown } = opened().read();

  assert.ok(![...pieces.keys(), ...notShown.map(({ file }) => file)].some(file => file.includes('launch.json')));
});

test('names lead to the right function: through index files, whole-module imports, objects of functions and equal names', () => {
  const repository = opened();
  repository.read();

  assert.deepEqual(repository.usesOf('src/routes/orders.ts#GET /orders/:id').ids.filter(id => id.includes('services')), ['src/services/orders.ts#findOrder']);
  assert.ok(repository.usesOf('src/routes/orders.ts#POST /orders').ids.includes('src/services/orders.ts#orders'));
  assert.ok(repository.usesOf('src/services/orders.ts#orders').ids.includes('src/lib/money.ts#totalOf'));
  assert.ok(repository.usesOf('src/lib/money.ts#totalOf').ids.includes('src/lib/money.ts#discounted'));
  assert.ok(!repository.usesOf('src/lib/money.ts#totalOf').ids.includes('src/lib/other.ts#discounted'));
});

test('the disk is looked at once per question, however many pieces there are', () => {
  const repository = opened();
  const asked = [];
  const { statSync } = fs;
  repository.read();
  fs.statSync = (...args) => { asked.push(args[0]); return statSync(...args); };
  try { buildPages(repository, FLOWS); } finally { fs.statSync = statSync; }

  assert.ok(asked.length <= 2 * git('ls-files', '-co', '--exclude-standard').split('\n').length, `${asked.length} looks`);
});

test('the entry points that reach a change are found', () => {
  const entries = opened().entryPoints();

  assert.deepEqual(entries.find(({ id }) => id === 'src/routes/orders.ts#POST /orders').reaches.sort(),
    ['src/lib/discount.ts#Discount', 'src/lib/money.ts#LARGEST_DISCOUNT', 'src/lib/money.ts#discounted', 'src/lib/money.ts#totalOf']);
  assert.ok(!entries.some(({ id }) => id.includes('GET /orders')));
});

test('a flow shows the way to the change in order, and nothing that has no part in it', () => {
  const { pages } = buildPages(opened(), FLOWS);
  const [page] = pages;

  assert.deepEqual(page.steps.map(({ id }) => id.split('#')[1]), ['POST /orders', 'orders', 'totalOf', 'discounted']);
  assert.deepEqual(page.steps.find(({ id }) => id.endsWith('#discounted')).values, ['src/lib/money.ts#LARGEST_DISCOUNT']);
  assert.deepEqual(page.types, ['src/lib/discount.ts#Discount']);
});

test('every changed line is somewhere on the page', () => {
  const { pages, pieces } = buildPages(opened(), FLOWS);
  const shown = { '+': new Set(), '-': new Set() };
  pages.flatMap(page => [...page.steps.flatMap(step => [step.id, ...step.values]), ...page.types]).filter(id => pieces[id].status !== 'same').forEach(id => pieces[id].rows.forEach(({ sign, text }) => {
    if (pieces[id].status === 'new') shown['+'].add(text); else if (sign !== ' ') shown[sign].add(text);
    if (pieces[id].movedFrom) { shown['+'].add(text); shown['-'].add(text); }
  }));
  git('add', '-AN');
  const missing = git('diff', 'master', '--', '.', ':!package-lock.json', ':!.claude').split('\n')
    .filter(line => /^[+-](?![+-]{2} )/.test(line) && line.slice(1).trim()).filter(line => !shown[line[0]].has(line.slice(1)));
  git('reset', '-q');

  assert.deepEqual(missing, []);
  assert.deepEqual(pages.find(({ id }) => id === 'not-shown').list.map(({ file }) => file), ['package-lock.json']);
});

test('a changed function shows its old and new lines with the line numbers of the file', () => {
  const { pieces } = buildPages(opened(), FLOWS);
  const { rows, what, look } = pieces['src/lib/money.ts#totalOf'];

  assert.deepEqual(rows.filter(({ sign }) => sign !== ' ').map(({ sign, text }) => sign + text.trim()), [
    '-export const totalOf = (items: { price: number }[]) => {', '+export const totalOf = (items: { price: number }[], discount?: Discount) => {',
    '-return round(sum);', '+return round(discounted(sum, discount));'
  ]);
  assert.equal(MONEY_NOW.split('\n')[rows.find(({ sign }) => sign === '+').line - 1], rows.find(({ sign }) => sign === '+').text);
  assert.equal(rows.find(({ sign }) => sign === '-').line, null);
  assert.deepEqual([what, look], ['Adds the prices up.', 'Is 50 percent the right limit?']);
});

test('new code is never folded away as "did not change", also when it uses a new constant', () => {
  const { openLines } = require('./differences');
  const rows = signs => [...signs].map((sign, n) => ({ sign, text: n === 9 ? 'return LIMIT;' : `line ${n}` }));
  const shown = (status, signs, constants) => rows(signs).map((_row, n) => n).filter(openLines({ status, rows: rows(signs) }, constants)).length;

  assert.equal(shown('new', '            ', ['LIMIT']), 12);
  assert.equal(shown('moved', '            ', ['LIMIT']), 12);
  assert.equal(shown('new', '            ', []), 12);
  assert.equal(shown('same', '            ', ['LIMIT']), 6);
  assert.equal(shown('changed', '+           ', []), 4);
});

test('"only" keeps the review to some folders and says what was left out', () => {
  const { pages, pieces } = buildPages(openRepository({ repo, base: 'master', branch: 'discounts', only: ['src/lib'] }), { flows: [] });

  assert.ok(!pieces['README.md']);
  assert.ok(pieces['src/lib/money.ts#totalOf']);
  assert.ok(pages.find(({ id }) => id === 'not-shown').list.some(({ file }) => file === 'README.md'));
});

test('a TypeScript that can not read code, such as version 7, is passed over for one that can', () => {
  const plain = path.join(root, 'shelf', 'plain');
  const place = (at, name, files) => Object.entries(files).forEach(([file, text]) => { fs.mkdirSync(path.join(at, 'node_modules', name), { recursive: true }); fs.writeFileSync(path.join(at, 'node_modules', name, file), text); });
  place(plain, 'typescript', { 'package.json': '{ "name": "typescript", "exports": { "./sync": "./sync.js" } }' });
  place(root, 'empty', { 'package.json': '{ "main": "index.js" }', 'index.js': 'exports.version = "7";' });
  place(path.join(root, 'far', 'home'), 'typescript', { 'package.json': '{ "main": "index.js" }', 'index.js': 'Object.assign(exports, { createProgram() {}, createClassifier() {}, from: "home" });' });
  const found = execFileSync('node', ['-p', `require(${JSON.stringify(path.join(__dirname, 'repository.js'))}).findTypescript(${JSON.stringify(plain)}).from`],
    { encoding: 'utf8', env: { ...env, REVIEW_HOME: path.join(root, 'far', 'home'), REVIEW_TYPESCRIPT: path.join(root, 'node_modules', 'empty') } });

  assert.equal(found.trim(), 'home');
});

let folder;
let setup;
test('prepare makes the review folder and tells what changed', async () => {
  const text = cli('prepare', '--base', 'master');
  folder = path.join(home, 'shop--discounts');
  setup = JSON.parse(fs.readFileSync(path.join(folder, 'setup.json'), 'utf8'));

  assert.equal(setup.repo, repo);
  // A port of its own, so that several runs of these tests never meet.
  const some = require('node:net').createServer();
  await new Promise(resolve => { some.listen(0, '127.0.0.1', resolve); });
  setup.port = some.address().port;
  await new Promise(resolve => { some.close(resolve); });
  fs.writeFileSync(path.join(folder, 'setup.json'), JSON.stringify(setup));
  assert.match(text, /POST \/orders/);
  assert.match(text, /src\/lib\/money\.ts#totalOf/);
  assert.match(text, /leads to 2 changed functions: discounted, totalOf; and 2 constants or types/);
  assert.match(cli('prepare', '--base', 'master', '--only', 'src/lib'), /4 files left out by --only/);
  cli('prepare', '--base', 'master');
  assert.ok(text.includes(folder));
  assert.equal(git('status', '--porcelain').includes('review'), false);
});

test('check names what is wrong or missing in flows.json', () => {
  const save = flows => fs.writeFileSync(path.join(folder, 'flows.json'), JSON.stringify(flows));
  save({ flows: [{ ...FLOWS.flows[0], start: ['src/routes/order.ts#POST /orders'] }] });
  assert.match(failing('check', folder), /src\/routes\/order\.ts#POST \/orders.*\n?.*src\/routes\/orders\.ts#POST \/orders/);
  save({ ...FLOWS, explain: {} });
  assert.match(cli('check', folder), /No explanation yet[\s\S]*src\/lib\/money\.ts#totalOf/);
  save(FLOWS);
  const text = cli('check', folder);
  assert.match(text, /create-order: 2 functions/);
  save({ ...FLOWS, flows: [{ id: 'adding-up', title: 'Adding up', start: ['src/lib/money.ts#totalOf'] }, ...FLOWS.flows] });
  assert.match(cli('check', folder), /create-order: nothing left to review here; 4 folded, from earlier flows/);
  save({ ...FLOWS, flows: [{ ...FLOWS.flows[0], also: ['src/lib/money.ts#imports'] }] });
  assert.match(cli('check', folder), /create-order: 2 functions, [^;]*1 other to review here/);
  save(FLOWS);
  assert.match(text, /In no flow[\s\S]*src\/lib\/old\.ts#unusedHelper/);
});

const serve = async (more = {}) => {
  const server = spawn('node', [CLI, 'serve', folder], { env: { ...env, ...more }, stdio: ['ignore', 'pipe', 'inherit'] });
  servers.push(server);
  await new Promise(resolve => { server.stdout.once('data', resolve); });
  return server;
};
const call = async (name, body) => {
  const response = await fetch(`http://localhost:${setup.port}/api/${name}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Review': 'yes' }, body: JSON.stringify(body) });
  return { status: response.status, ...await response.json() };
};
const waiting = () => {
  const run = spawn('node', [CLI, 'wait', folder], { env });
  let text = '';
  run.stdout.on('data', part => { text += part; });
  servers.push(run);
  return new Promise(resolve => { run.on('exit', () => resolve(text)); });
};

test('a port that another program uses is never taken for the review page', async () => {
  const other = spawn('node', ['-e', `require('http').createServer((q, r) => r.end('{"result":{},"review":{"batches":[{"id":"b1","changed":[]}]}}')).listen(${setup.port}, () => console.log('on'))`]);
  servers.push(other);
  await new Promise(resolve => { other.stdout.once('data', resolve); });
  const answers = path.join(root, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ batch: 'b1', summary: 'Done.', replies: [] }));

  assert.match(failing('answer', folder, answers), /page is not running/);
  assert.match(failing('serve', folder), new RegExp(`Port ${setup.port} is used by another program[\\s\\S]*prepare`));
  const text = cli('prepare', '--base', 'master');
  const { port } = JSON.parse(fs.readFileSync(path.join(folder, 'setup.json'), 'utf8'));
  assert.notEqual(port, setup.port);
  assert.ok(text.includes(`http://localhost:${port}`));

  servers.pop().kill();
  await new Promise(resolve => { other.on('exit', resolve); });
  fs.writeFileSync(path.join(folder, 'setup.json'), JSON.stringify(setup));
  await serve();
  assert.match(failing('serve', folder), /already open at http:\/\/localhost/);
  cli('prepare', '--base', 'master');
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, 'setup.json'), 'utf8')).port, setup.port);
  const page = servers.pop();
  page.kill();
  await new Promise(resolve => { page.on('exit', resolve); });
});

test('a PORT set in the terminal does not move the page away from where the other commands look for it', async () => {
  await serve({ PORT: String(setup.port + 1) });
  const { folder: served } = await call('status');
  const page = servers.pop();
  page.kill();
  await new Promise(resolve => { page.on('exit', resolve); });

  assert.equal(served, folder);
});

test('the page takes approvals, comments and edits, wakes Claude, and shows what came of them', async () => {
  await serve();
  const id = 'src/lib/money.ts#totalOf';
  const other = 'src/lib/money.ts#discounted';
  const untouched = 'src/services/orders.ts#findOrder';
  const { pieces } = await call('code');
  const row = pieces[id].rows.findIndex(({ sign }) => sign === '+');
  const mine = pieces[id].code.replace('const sum', 'const all').replace('(sum,', '(all,');

  assert.equal((await call('status')).listening, false);
  assert.equal((await call('approve', { ids: [id, other], ok: true })).status, 200);
  const { result: comment } = await call('note', { page: 'create-order', piece: other, kind: 'comment', row: 0, text: 'Why 50?' });
  const { result: line } = await call('note', { page: 'create-order', piece: id, kind: 'comment', row, text: 'Long line' });
  const { result: edit } = await call('note', { page: 'create-order', piece: id, kind: 'edit', text: '', after: mine });
  assert.equal(line.line, pieces[id].rows[row].line);
  assert.equal(line.lineText, pieces[id].rows[row].text);

  const heard = waiting();
  while (!(await call('status')).listening) await new Promise(resolve => { setTimeout(resolve, 200); });
  await call('send', {});
  const text = await heard;
  assert.ok(text.includes('Why 50?') && text.includes('const all') && text.includes('answer'));
  assert.equal((await call('note', { id: comment.id, page: 'create-order', piece: other, kind: 'comment', text: 'Too late' })).status, 400);

  write('src/lib/money.ts', MONEY_NOW.replace(pieces[id].code, mine));
  write('src/services/orders.ts', fs.readFileSync(path.join(repo, 'src/services/orders.ts'), 'utf8').replace('=> store[id];', '=> store[id] ?? null;'));
  const answers = path.join(root, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ batch: 'b1', summary: 'Tests pass.', replies: [{ note: comment.id, status: 'answered', text: 'It is the shop limit.' }] }));
  assert.match(failing('answer', folder, answers), /no answer yet/i);
  fs.writeFileSync(answers, JSON.stringify({ batch: 'b1', summary: 'Tests pass.', replies: [
    { note: comment.id, status: 'answered', text: 'It is the shop limit.' }, { note: line.id, status: 'done', text: 'Shorter now.' }, { note: edit.id, status: 'done', text: 'Applied.' }
  ] }));
  cli('answer', folder, answers);

  const { review, pieces: now } = await call('code');
  assert.equal(review.batches[0].status, 'done');
  assert.deepEqual(review.batches[0].changed.map(({ piece }) => piece).sort(), [id, untouched].sort());
  assert.match(review.batches[0].changed.find(({ piece }) => piece === untouched).before, /=> store\[id\];/);
  assert.equal(review.approved[id].hash, now[id].hash, 'an own edit that was applied as written stays approved');
  assert.equal(now[untouched].status, 'changed');
});

test('an unchanged step on the way comes without its code, and with it when it is opened', async () => {
  const id = 'src/routes/orders.ts#POST /orders';
  const { pieces } = await call('code');
  const opened = await call(`piece?id=${encodeURIComponent(id)}`);

  assert.equal(pieces[id].isBrief, true);
  assert.equal(pieces[id].rows, undefined);
  assert.match(opened.rows[0].text, /router\.post/);
  const { result: note } = await call('note', { page: 'create-order', piece: id, kind: 'edit', after: 'router.post();' });
  assert.match(note.before, /router\.post\('\/orders'/);
  await call('discard', { id: note.id });
});

test('only the page itself may write, and only from this computer', async () => {
  const url = `http://localhost:${setup.port}/api/send`;
  assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 403);
  const answer = await new Promise(resolve => { require('node:http').get({ port: setup.port, path: '/api/code', headers: { Host: 'elsewhere.example' } }, resolve); });
  assert.equal(answer.statusCode, 403);
});

test('on another branch the page says so and takes nothing', async () => {
  git('stash', '-qu');
  git('checkout', '-q', 'master');
  const { wrongBranch } = await call('status');
  const refused = await call('approve', { ids: ['src/lib/money.ts#totalOf'], ok: true });
  git('checkout', '-q', 'discounts');
  git('stash', 'pop', '-q');

  assert.equal(wrongBranch, 'master');
  assert.equal(refused.status, 409);
  assert.equal((await call('status')).wrongBranch, null);
});

test('what Claude changed also lists files that are left out of the review, and a file that went back to how it was', async () => {
  const file = path.join(folder, 'setup.json');
  fs.writeFileSync(file, JSON.stringify({ ...setup, only: ['src/lib'] }));
  servers.shift().kill();
  await new Promise(resolve => { setTimeout(resolve, 300); });
  await serve();
  const { result: note } = await call('note', { page: 'create-order', piece: 'src/lib/money.ts#discounted', kind: 'comment', text: 'Test this' });
  await call('send', {});
  write('src/test/money.test.ts', 'describe(\'totalOf\', () => { it(\'adds\', () => {}); });\n');
  write('src/services/orders.ts', fs.readFileSync(path.join(repo, 'src/services/orders.ts'), 'utf8').replace(' ?? null;', ' ?? undefined;'));
  write('README.md', '# Shop\n\nSells things.\n');
  const { review } = await call('answer', { batch: 'b2', summary: 'Done.', replies: [{ note: note.id, status: 'done', text: 'Tested.' }] });
  const changed = Object.fromEntries(review.batches[1].changed.map(({ piece, before: old, after: now }) => [piece, [old, now]]));

  assert.deepEqual(Object.keys(changed).sort(), ['README.md', 'src/services/orders.ts', 'src/test/money.test.ts']);
  assert.match(changed['src/test/money.test.ts'][0], /^describe\('totalOf', \(\) => \{\}\);/);
  assert.match(changed['src/services/orders.ts'][0], /\?\? null;/);
  assert.match(changed['README.md'][1], /Sells things\./);
  assert.ok(!fs.existsSync(path.join(folder, 'before-b2.json')));
  fs.writeFileSync(file, JSON.stringify(setup));
});

test('real runs are recorded with what each function got and gave, without secrets and without the network', async () => {
  const script = path.join(folder, 'record.js');
  fs.writeFileSync(script, `
const review = require(${JSON.stringify(path.join(__dirname, 'record.js'))}).recorder(__dirname, { hide: ['s3cret'] });
review.fake('src/services/orders.ts', { orders: { create: review.outside('Saves the order', async (id, items) => ({ id, total: review.load('src/lib/money.ts').totalOf(items, { percent: 10 }), token: 'abc', note: 's3cret' })) }, findOrder: async () => null });
review.fake('src/loaders/redis.ts', { client: {} });
(async () => {
  const { orders } = review.load('src/services/index.ts');
  await review.example({ flow: 'create-order', title: 'Ten percent off', situation: 'Two things', input: { id: 'o1', items: [{ price: 10 }, { price: 20 }] } }, ({ id, items }) => orders.create(id, items));
  await review.example({ flow: 'create-order', title: 'No network', input: {} }, () => fetch('http://127.0.0.1:8099'));
  review.save();
})();
`);
  const said = execFileSync('node', [script], { env, encoding: 'utf8' });
  assert.match(said, /Nothing loaded these fakes[^\n]*src\/loaders\/redis\.ts/);
  assert.ok(!/Nothing loaded these fakes[^\n]*orders\.ts/.test(said));
  const { examples } = await call('runs?flow=create-order');
  const [first, second] = examples;

  assert.equal(first.answer.total, 27);
  assert.equal(first.answer.token, '(hidden)');
  assert.equal(first.answer.note, '(hidden)');
  assert.equal(first.steps[0].outside, 'Saves the order');
  assert.equal(first.steps[0].steps[0].name, 'totalOf');
  assert.ok(first.steps[0].steps[0].steps.some(({ name, gave }) => name === 'discounted' && gave === 27));
  assert.match(second.refused.message, /network/i);
});
