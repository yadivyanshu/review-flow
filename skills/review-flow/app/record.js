/*
 * Runs the repository's own functions and notes what each one got and gave, for the examples on the review page. Used from a small script in
 * the review folder; SKILL.md shows one. The network is blocked unless it is asked for, so a script can't reach a real database by accident.
 */
const { AsyncLocalStorage } = require('async_hooks');
const fs = require('fs');
const Module = require('module');
const net = require('net');
const path = require('path');

const { openRepository, TEST } = require('./repository');

const SECRET = /token|secret|password|passwd|authorization|api[-_]?key|cookie|credential/i;
const HIDDEN = '(hidden)';

const recorder = (folder, { hide = [], network = false } = {}) => {
  const setup = JSON.parse(fs.readFileSync(path.join(folder, 'setup.json'), 'utf8'));
  const { repo } = setup;
  const { ts } = openRepository(setup);
  const current = new AsyncLocalStorage();
  const examples = [];
  const fakes = new Map();

  // ---------- noting values ----------
  const hidden = text => hide.filter(Boolean).reduce((result, secret) => result.split(secret).join(HIDDEN), text);
  const snap = (value, depth = 0) => {
    if (value === undefined || value === null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value === 'string') return hidden(value.length > 260 ? `${value.slice(0, 260)}… (${value.length} characters)` : value);
    if (typeof value === 'function') return '(function)';
    if (typeof value !== 'object' || value instanceof RegExp || value instanceof Date) return String(value);
    if (value instanceof Error) return hidden(value.message);
    if (depth > 5) return '…';
    if (value instanceof Map) return snap(Object.fromEntries([...value].map(([key, item]) => [String(key), item])), depth);
    if (value instanceof Set) return snap([...value], depth);
    if (Array.isArray(value)) return [...value.slice(0, 4).map(item => snap(item, depth + 1)), ...(value.length > 4 ? [`… and ${value.length - 4} more`] : [])];
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    const shown = entries.slice(0, 24).map(([key, item]) => [key, SECRET.test(key) && item && typeof item !== 'object' ? HIDDEN : snap(item, depth + 1)]);
    return Object.fromEntries(entries.length > 24 ? [...shown, ['…', `${entries.length - 24} more fields`]] : shown);
  };
  const errorOf = error => ({ message: hidden([error?.message ?? String(error), error?.cause?.message].filter(Boolean).join(': ')).slice(0, 700) });

  const noting = (about, parameters, work) => function noted(...args) {
    const parent = current.getStore();
    const run = () => work.apply(this, args);
    if (!parent) return run();
    const same = parent.steps.filter(step => step.name === about.name && step.outside === about.outside);
    if (same.length >= 3) { same[0].times += 1; return current.run({ steps: [] }, run); }
    const step = { ...about, times: 1, steps: [], took: 0, given: {} };
    parent.steps.push(step);
    args.forEach((value, n) => { if (value !== undefined) step.given[parameters[n] ?? `value ${n + 1}`] = snap(value); });
    const started = Date.now();
    const done = change => { step.took = Date.now() - started; Object.assign(step, change); };
    try {
      const result = current.run(step, run);
      if (typeof result?.then === 'function') return result.then(value => { done({ gave: snap(value) }); return value; }, error => { done({ failed: errorOf(error) }); throw error; });
      done({ gave: snap(result) });
      return result;
    } catch (error) { done({ failed: errorOf(error) }); throw error; }
  };

  // ---------- loading the repository's code; the files themselves stay untouched ----------
  global.reviewNoted = (name, file, parameters, work) => noting({ name, file }, parameters, work);
  const wrapping = file => ({ factory }) => source => {
    const wrap = declaration => {
      const { initializer: work, name } = declaration;
      if (!work || !(ts.isArrowFunction(work) || ts.isFunctionExpression(work)) || !ts.isIdentifier(name) || work.asteriskToken) return declaration;
      const parameters = work.parameters.map(parameter => factory.createStringLiteral(parameter.name.getText(source).replace(/\s+/g, ' ')));
      return factory.updateVariableDeclaration(declaration, name, undefined, undefined, factory.createCallExpression(factory.createIdentifier('reviewNoted'), undefined,
        [factory.createStringLiteral(name.text), factory.createStringLiteral(file), factory.createArrayLiteralExpression(parameters), work]));
    };
    return factory.updateSourceFile(source, source.statements.map(statement => (ts.isVariableStatement(statement)
      ? factory.updateVariableStatement(statement, statement.modifiers, factory.updateVariableDeclarationList(statement.declarationList, statement.declarationList.declarations.map(wrap))) : statement)));
  };
  const config = ts.findConfigFile(repo, ts.sys.fileExists);
  const options = config?.startsWith(repo) ? ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config, ts.sys, path.dirname(config)).options : {};
  const compile = (module, filename) => {
    const file = path.relative(repo, filename);
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename, transformers: { before: TEST.test(file) ? [] : [wrapping(file)] },
      compilerOptions: { ...options, module: ts.ModuleKind.CommonJS, moduleResolution: undefined, target: ts.ScriptTarget.ES2020, esModuleInterop: true, sourceMap: false, declaration: false, isolatedModules: true }
    });
    return module._compile(outputText, filename);
  };
  ['.ts', '.tsx', '.mts', '.cts'].forEach(extension => { Module._extensions[extension] = compile; });
  const resolve = Module._resolveFilename;
  Module._resolveFilename = (name, parent, ...others) => {
    try { return resolve(name, parent, ...others); } catch (error) {
      const found = parent?.filename && ts.resolveModuleName(name, parent.filename, options, ts.sys).resolvedModule?.resolvedFileName;
      if (found && !/\.d\.[cm]?ts$/.test(found)) return found;
      throw error;
    }
  };
  const load = Module._load;
  const used = new Set();
  Module._load = (name, parent, ...others) => {
    if (fakes.has(name)) { used.add(name); return fakes.get(name); }
    if (fakes.size && parent && !Module.builtinModules.includes(name.replace(/^node:/, ''))) {
      const filename = Module._resolveFilename(name, parent);
      if (fakes.has(filename)) { used.add(filename); return fakes.get(filename); }
    }
    return load(name, parent, ...others);
  };
  if (!network) net.Socket.prototype.connect = () => { throw new Error('The network is blocked while recording. Fake this call, or allow the network on purpose'); };

  return {
    /** Loads a file of the repository, for example load('src/services/orders.ts'). */
    load: file => require(path.join(repo, file)),
    /** Puts something in the place of a file of the repository or of a package. Call it before load. */
    fake: (name, exports) => { const file = path.join(repo, name); fakes.set(fs.existsSync(file) ? file : name, { __esModule: true, ...exports }); },
    /** A function that stands for something outside the code, such as a database or another service; the page shows each call under this name. */
    outside: (label, work) => noting({ outside: label }, [], work),
    async example({ flow, title, situation, input }, work) {
      const top = { steps: [] };
      const found = { flow, title, situation, input: snap(input) };
      const started = Date.now();
      try { found.answer = snap(await current.run(top, () => work(input))); } catch (error) { found.refused = errorOf(error); }
      examples.push({ ...found, took: Date.now() - started, steps: top.steps });
      console.log(`${flow}: ${title}${found.refused ? `   refused: ${found.refused.message.slice(0, 120)}` : ''}`);
    },
    save() {
      fs.writeFileSync(path.join(folder, 'runs.json'), JSON.stringify({ recordedAt: new Date().toISOString(), examples }, null, 1));
      console.log(`${examples.length} examples saved.`);
      const unused = [...fakes.keys()].filter(name => !used.has(name)).map(name => (path.isAbsolute(name) ? path.relative(repo, name) : name));
      if (unused.length) console.log(`Nothing loaded these fakes, so the real code may have run instead. Is the path right? ${unused.join(', ')}`);
    }
  };
};

module.exports = { recorder };
