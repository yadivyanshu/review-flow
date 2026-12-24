/*
 * Reads a repository as it is on disk now and compares it with the base branch. Code files are split into pieces (one function, route,
 * constant or type each), and the TypeScript compiler tells which piece uses which. Other files are one piece each. Nothing is changed.
 */
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

/** Where the reviews are kept. */
const HOME = process.env.REVIEW_HOME || path.join(os.homedir(), '.review-flow');
const CODE = /\.[cm]?[jt]sx?$/;
const NOT_CODE = /\.d\.[cm]?ts$|\.min\.js$/;
const TEST = /(^|\/)(tests?|__tests__|__mocks__|specs?|e2e)\/|\.(test|spec|e2e)\.[cm]?[jt]sx?$/;
const LOCK = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|Gemfile\.lock|poetry\.lock|Cargo\.lock|go\.sum)$/;
/** The entry that starts the review page is added here, and is no part of the work. */
const OWN = '.claude/launch.json';
const MOST_LINES = 3000;
const VERBS = ['get', 'post', 'put', 'patch', 'delete', 'all', 'use', 'head', 'options'];

const hashOf = text => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);

/** Folders where TypeScript may be: the repository's own first, then others on this computer. */
const typescriptPlaces = function* (repo) {
  const inside = folder => path.join(folder, 'node_modules/typescript');
  const globally = () => { try { return [path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'typescript')]; } catch { return []; } };
  const beside = fs.readdirSync(path.dirname(repo), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => path.join(path.dirname(repo), entry.name));
  if (process.env.REVIEW_TYPESCRIPT) yield process.env.REVIEW_TYPESCRIPT;
  yield* [repo, ...beside, HOME].map(inside);
  yield* globally();
  yield* ['/usr/local/lib', '/opt/homebrew/lib', '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions', '/usr/share/code/resources/app/extensions'].map(inside);
};
/** Version 7 can't be loaded to read code with, so a TypeScript that does not fit is passed over for the next one. */
const findTypescript = repo => {
  for (const place of typescriptPlaces(repo)) {
    if (fs.existsSync(path.join(place, 'package.json'))) {
      try { const ts = require(place); if (ts.createProgram && ts.createClassifier) return ts; } catch { /* the next one may fit */ }
    }
  }
  return null;
};

const openRepository = ({ repo, base, branch, only = [] }) => {
  const ts = findTypescript(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'pipe'] });
  const listed = text => text.split('\0').filter(Boolean);
  const absolute = file => path.join(repo, file);
  const isFile = file => fs.lstatSync(absolute(file), { throwIfNoEntry: false })?.isFile() ?? false;
  const isIn = file => !only.length || only.some(place => file === place || file.startsWith(`${place.replace(/\/$/, '')}/`));

  // ---------- splitting a file ----------
  const isFunction = node => node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
  const isGlue = statement => ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)
    || (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression));
  /** `router.post('/x', ...)` and `router.route('/x').post(...)` become "POST /x", `consumer.on('x', ...)` stays as it is written, anything else is named by its first words. */
  const nameOfCall = statement => {
    const calls = [];
    let node = ts.isExpressionStatement(statement) ? statement.expression : undefined;
    while (node && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      calls.unshift({ method: node.expression.name.text, first: node.arguments[0], object: node.expression.expression });
      node = node.expression.expression;
    }
    const place = calls.find(({ first }) => first && ts.isStringLiteralLike(first));
    if (place?.first.text.startsWith('/')) {
      const verbs = calls.map(({ method }) => method).filter(method => VERBS.includes(method));
      if (verbs.length) return `${[...new Set(verbs)].map(verb => verb.toUpperCase()).join(', ')} ${place.first.text}`;
    }
    const words = text => text.replace(/\s+/g, ' ').replace(/ ?\. ?/g, '.').trim();
    return place ? `${words(place.object.getText()).slice(0, 40)}.${place.method}('${place.first.text}')` : words(statement.getText()).slice(0, 60).trim();
  };
  const namesOf = statement => {
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.flatMap(({ name }) => (ts.isIdentifier(name) ? [name.text]
        : name.elements.filter(ts.isBindingElement).map(element => element.name.getText())));
    }
    if (statement.name) return [statement.name.text];
    if (ts.isExportAssignment(statement) || ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) return ['default'];
    return [nameOfCall(statement)];
  };
  const kindOf = statement => {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) return 'type';
    if (ts.isVariableStatement(statement)) return isFunction(statement.declarationList.declarations[0].initializer) ? 'function' : 'value';
    return 'function';
  };
  const parsed = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.ES2020, true);
  const piecesOf = (file, source) => {
    const { text } = source;
    const lineAt = position => source.getLineAndCharacterOfPosition(position).line + 1;
    const taken = {};
    const glue = [];
    const pieces = [];
    source.statements.forEach(statement => {
      const comments = ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? [];
      const start = comments.length ? comments[0].pos : statement.getStart();
      const end = (ts.getTrailingCommentRanges(text, statement.end) ?? []).pop()?.end ?? statement.end;
      const code = text.slice(start, end);
      if (isGlue(statement)) { glue.push(code); return; }
      const names = namesOf(statement);
      const name = names[0] ?? 'nothing';
      taken[name] = (taken[name] ?? 0) + 1;
      const id = `${file}#${name}${taken[name] > 1 ? `~${taken[name]}` : ''}`;
      pieces.push({ id, file, name, names, kind: kindOf(statement), code, line: lineAt(start), codeLine: lineAt(statement.getStart()), statement });
    });
    const last = (ts.getLeadingCommentRanges(text, source.endOfFileToken.getFullStart()) ?? []).map(({ pos, end }) => text.slice(pos, end));
    const code = [...glue, ...last].join('\n');
    if (code) pieces.push({ id: `${file}#imports`, file, name: path.basename(file), names: [], kind: 'imports', code, line: null, codeLine: 1 });
    return pieces.map(piece => ({ ...piece, hash: hashOf(piece.code) }));
  };

  // ---------- the program, kept between reads ----------
  const sources = new Map();
  let options;
  let state = { stamp: '' };
  const programOf = files => {
    if (!options) {
      const config = ts.findConfigFile(repo, ts.sys.fileExists);
      const read = config?.startsWith(repo) ? ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config, ts.sys, path.dirname(config)).options : {};
      options = { ...read, noEmit: true, types: [], skipLibCheck: true, allowJs: true, checkJs: false, composite: false, incremental: false, declaration: false };
    }
    const host = ts.createCompilerHost(options, true);
    const fromDisk = host.getSourceFile;
    host.getSourceFile = (name, ...rest) => {
      const changedAt = fs.statSync(name, { throwIfNoEntry: false })?.mtimeMs;
      const known = sources.get(name);
      if (known && known.changedAt === changedAt) return known.source;
      const source = fromDisk(name, ...rest);
      sources.set(name, { changedAt, source });
      return source;
    };
    const cache = ts.createModuleResolutionCache(repo, name => name, options);
    // Packages are left out: only the repository's own code is followed.
    host.resolveModuleNames = (names, from) => names.map(name => {
      const { resolvedModule } = ts.resolveModuleName(name, from, options, host, cache);
      return resolvedModule && !resolvedModule.resolvedFileName.includes('/node_modules/') ? resolvedModule : undefined;
    });
    return ts.createProgram(files.map(absolute), options, host);
  };

  // ---------- what changed ----------
  const baseCommit = () => git('merge-base', 'HEAD', base).trim();
  const currentBranch = () => { const name = git('rev-parse', '--abbrev-ref', 'HEAD').trim(); return name === 'HEAD' ? git('rev-parse', '--short', 'HEAD').trim() : name; };
  const allFiles = () => listed(git('ls-files', '-coz', '--exclude-standard')).filter(isFile);
  const changedFiles = from => {
    const parts = listed(git('diff', '--name-status', '-z', '-M', from, '--'));
    const found = [];
    while (parts.length) {
      const kind = parts.shift()[0];
      const old = parts.shift();
      found.push(kind === 'R' || kind === 'C' ? { file: parts.shift(), old: kind === 'R' ? old : undefined } : { file: old, old: kind === 'A' ? undefined : old, isGone: kind === 'D' });
    }
    return [...found, ...listed(git('ls-files', '-oz', '--exclude-standard')).filter(isFile).map(file => ({ file }))].filter(({ file }) => file !== OWN);
  };
  const stamp = () => [git('rev-parse', 'HEAD', base, '--abbrev-ref', 'HEAD'), ...[...new Set(allFiles())].map(file => fs.statSync(absolute(file)).mtimeMs)].join('-');
  const oldTexts = new Map();
  const oldText = (from, file) => {
    const key = `${from}:${file}`;
    if (!oldTexts.has(key)) oldTexts.set(key, git('show', key));
    return oldTexts.get(key);
  };
  const linesIn = text => text.split('\n').length;

  const read = () => {
    const now = stamp();
    if (state.stamp === now) return state;
    const from = baseCommit();
    const isCode = file => Boolean(ts) && CODE.test(file) && !NOT_CODE.test(file) && !TEST.test(file);
    const codeFiles = [...new Set(allFiles())].filter(isCode);
    const pieces = new Map();
    const owners = new Map();
    const notShown = [];
    const program = ts && programOf(codeFiles);
    codeFiles.forEach(file => {
      const source = program.getSourceFile(absolute(file));
      if (source) piecesOf(file, source).forEach(piece => { pieces.set(piece.id, { ...piece, status: 'same' }); if (piece.statement) owners.set(piece.statement, piece.id); });
    });

    const gone = new Map();
    const leftOut = new Map();
    changedFiles(from).forEach(({ file, old, isGone }) => {
      const before = old === undefined ? '' : oldText(from, old);
      if (!isIn(file)) {
        notShown.push({ file, why: 'Left out of this review' });
        const code = isGone ? '' : fs.readFileSync(absolute(file), 'utf8');
        if (!LOCK.test(file) && !`${before}${code}`.includes('\0')) leftOut.set(file, { id: file, file, name: path.basename(file), code, before, hash: hashOf(code) });
        return;
      }
      if (isCode(file) && linesIn(before) <= 4 * MOST_LINES) {
        const was = new Map(old === undefined ? [] : piecesOf(file, parsed(file, before)).map(piece => [piece.id, piece]));
        [...(isGone ? [] : pieces.values())].filter(piece => piece.file === file).forEach(piece => {
          const earlier = was.get(piece.id);
          was.delete(piece.id);
          Object.assign(piece, { status: !earlier ? 'new' : earlier.hash === piece.hash ? 'same' : 'changed', before: earlier?.code ?? '' });
        });
        was.forEach(piece => gone.set(piece.id, { ...piece, statement: undefined, before: piece.code, code: '', hash: hashOf(''), status: 'removed' }));
        return;
      }
      const code = isGone ? '' : fs.readFileSync(absolute(file), 'utf8');
      const why = LOCK.test(file) ? 'Made by the package manager' : `${before}${code}`.includes('\0') ? 'Not a text file' : Math.max(linesIn(before), linesIn(code)) > MOST_LINES ? 'Very long' : '';
      if (why) { notShown.push({ file, why: `${why}, ${linesIn(code)} lines` }); return; }
      if (before === code) return;
      pieces.set(file, {
        id: file, file, name: path.basename(file), names: [], kind: TEST.test(file) ? 'test' : 'file', code, before, hash: hashOf(code), line: 1, codeLine: 1,
        status: isGone ? 'removed' : old === undefined ? 'new' : 'changed'
      });
    });
    // The same name gone from one file and new in another was moved.
    const added = [...pieces.values()].filter(({ status, kind }) => status === 'new' && !['imports', 'file', 'test'].includes(kind));
    gone.forEach(piece => {
      const [target, ...others] = added.filter(({ name, status }) => status === 'new' && name === piece.name);
      const isOnly = target && !others.length && [...gone.values()].filter(({ name }) => name === piece.name).length === 1;
      if (isOnly) { Object.assign(target, { status: 'moved', movedFrom: piece.file, before: piece.before }); return; }
      if (!pieces.has(piece.id)) pieces.set(piece.id, piece);
    });

    state = { stamp: now, from, pieces, owners, notShown, leftOut, checker: program?.getTypeChecker(), importsOf: file => pieces.get(`${file}#imports`)?.hash ?? '' };
    return state;
  };

  // ---------- which piece uses which ----------
  const known = new Map();
  const isKey = node => {
    const { parent } = node;
    return ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node)
      || (ts.isBindingElement(parent) && parent.propertyName === node);
  };
  /** What was read last; only `read` looks at the disk again, so that one answer is never made of two versions of the code. */
  const latest = () => (state.pieces ? state : read());
  const usesOf = id => {
    const { pieces, owners, checker, importsOf } = latest();
    const piece = pieces.get(id);
    if (!piece?.statement) return { ids: [], links: {} };
    const key = `${id}:${piece.hash}:${importsOf(piece.file)}`;
    if (!known.has(key)) {
      const links = {};
      const ownerOf = declaration => {
        let node = declaration;
        while (node && node.parent && !ts.isSourceFile(node.parent)) node = node.parent;
        return node && owners.get(node);
      };
      const targetOf = node => {
        let symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        return (symbol?.declarations ?? []).map(ownerOf).find(Boolean);
      };
      const visit = node => {
        if (ts.isIdentifier(node) && !isKey(node) && !(node.text in links)) {
          let target;
          try { target = targetOf(node); } catch { target = undefined; }
          const isMember = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
          if (target && target !== id && !(isMember && pieces.get(target).kind === 'type')) links[node.text] = target;
        }
        ts.forEachChild(node, visit);
      };
      visit(piece.statement);
      known.set(key, links);
    }
    const links = Object.fromEntries(Object.entries(known.get(key)).filter(([, target]) => pieces.has(target)));
    return { ids: [...new Set(Object.values(links))], links };
  };

  const isChanged = piece => piece.status !== 'same';
  /** Everything a list of pieces leads to, and which of it is changed or leads to something changed. */
  const relevantFrom = starts => {
    const { pieces } = latest();
    const usedBy = new Map();
    const seen = new Set(starts);
    const queue = [...starts];
    while (queue.length) {
      const id = queue.pop();
      usesOf(id).ids.forEach(next => {
        usedBy.set(next, [...(usedBy.get(next) ?? []), id]);
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
      });
    }
    const relevant = new Set([...seen].filter(id => pieces.has(id) && isChanged(pieces.get(id))));
    const back = [...relevant];
    while (back.length) (usedBy.get(back.pop()) ?? []).forEach(id => { if (!relevant.has(id)) { relevant.add(id); back.push(id); } });
    return relevant;
  };

  /** Functions, routes and constants that nothing else uses and that lead to a change, with the changed pieces they reach. */
  const entryPoints = () => {
    const { pieces } = read();
    const all = [...pieces.values()].filter(({ statement }) => statement);
    const usedBy = new Map();
    all.forEach(({ id }) => usesOf(id).ids.forEach(next => usedBy.set(next, [...(usedBy.get(next) ?? []), id])));
    const reaches = new Map();
    all.filter(isChanged).forEach(({ id }) => {
      const seen = new Set([id]);
      const queue = [id];
      while (queue.length) {
        const at = queue.pop();
        const above = usedBy.get(at) ?? [];
        if (!above.length) reaches.set(at, [...(reaches.get(at) ?? []), id]);
        above.forEach(next => { if (!seen.has(next)) { seen.add(next); queue.push(next); } });
      }
    });
    return [...reaches].map(([id, ids]) => ({ id, reaches: ids })).sort((a, b) => b.reaches.length - a.reaches.length);
  };

  /** A whole file as it is now, for one that no longer differs from the base. */
  const textOf = file => (isFile(file) ? fs.readFileSync(absolute(file), 'utf8') : '');

  return { repo, ts, git, base, branch, read, isIn, textOf, usesOf, relevantFrom, entryPoints, isChanged, stamp, currentBranch, baseCommit, changedFiles };
};

module.exports = { openRepository, findTypescript, hashOf, HOME, TEST };
