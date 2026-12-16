import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { builtinModules } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import ts from 'typescript';

const repoRoot = path.resolve(fileURLToPath(import.meta.url), '../../..');

// Loaded via jiti at runtime, which resolves `.js` specifiers against `.ts`
// files — the exactness guarantee below does not apply to them.
const JITI_DIRS = new Set([path.join(repoRoot, 'server/agent-sdks/pi/extensions')]);
const SKIP_DIRS = new Set(['node_modules', '.data', 'dist']);
const TEST_ONLY_DIRS = new Set([path.join(repoRoot, 'server/test-utils')]);
const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((mod) => `node:${mod}`)]);

/** Static type-import paths (`@param {import('…')}`) live in comments — not runtime modules. */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '');
}

function walk(dir, { skipJiti = true, skipTests = false } = {}) {
  if (skipJiti && JITI_DIRS.has(dir)) return [];
  if (skipTests && TEST_ONLY_DIRS.has(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      if (skipTests && entry.name === '__tests__') continue;
      out.push(...walk(p, { skipJiti, skipTests }));
    } else if (/\.(js|ts|mjs|cjs)$/.test(entry.name)) {
      if (skipTests && /\.test\.(js|ts|mjs|cjs)$/.test(entry.name)) continue;
      out.push(p);
    }
  }
  return out;
}

function toPackageName(specifier) {
  if (
    !specifier ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('#') ||
    specifier.startsWith('http:') ||
    specifier.startsWith('https:')
  ) {
    return null;
  }
  if (NODE_BUILTINS.has(specifier)) return null;
  const firstSegment = specifier.split('/')[0];
  if (NODE_BUILTINS.has(firstSegment)) return null;
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return firstSegment;
}

function isTypeOnlyImportClause(importClause) {
  if (!importClause) return false;
  if (importClause.isTypeOnly) return true;
  if (importClause.name) return false;
  const { namedBindings } = importClause;
  if (!namedBindings || !ts.isNamedImports(namedBindings)) return false;
  return namedBindings.elements.length > 0 && namedBindings.elements.every((el) => el.isTypeOnly);
}

function extractRuntimeBareImports(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, false, scriptKind);
  const packages = new Set();

  function record(specifier) {
    const pkg = toPackageName(specifier);
    if (pkg) packages.add(pkg);
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!isTypeOnlyImportClause(node.importClause)) {
        record(node.moduleSpecifier.text);
      }
    } else if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0];
      if (ts.isStringLiteralLike(firstArg)) {
        const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
        const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
        if (isDynamicImport || isRequire) {
          record(firstArg.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return packages;
}

describe('server and shared ESM import specifiers', () => {
  it('resolve every relative specifier to an exact file (node does not map .js to .ts)', () => {
    // Node strips types natively without extension rewriting: a `.js`
    // specifier must be a real `.js` file and a `.ts` specifier a real `.ts`
    // file. Vitest and tsc both accept `.js` pointing at a `.ts` module, so
    // this only fails at production boot — pin the graph statically instead.
    const problems = [];
    for (const file of [
      ...walk(path.join(repoRoot, 'server')),
      ...walk(path.join(repoRoot, 'shared')),
      ...walk(path.join(repoRoot, 'scripts')),
    ]) {
      const src = stripComments(fs.readFileSync(file, 'utf8'));
      for (const m of src.matchAll(/(?:from\s+|import\s+|import\(\s*)['"](\.\.?\/[^'"]+)['"]/g)) {
        const resolved = path.resolve(path.dirname(file), m[1]);
        if (!fs.existsSync(resolved)) {
          problems.push(`${path.relative(repoRoot, file)} imports missing ${m[1]}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('declare every bare package imported by production runtime code in package.json dependencies', () => {
    // Production `npm ci --omit=dev` only installs `dependencies`. Importing a
    // devDependency or a transitive package works in dev/test but crashes at
    // production boot with ERR_MODULE_NOT_FOUND.
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const prodDeps = new Set(Object.keys(pkg.dependencies ?? {}));

    const runtimeFiles = [
      ...walk(path.join(repoRoot, 'server'), { skipJiti: false, skipTests: true }),
      ...walk(path.join(repoRoot, 'shared'), { skipJiti: false, skipTests: true }),
      ...walk(path.join(repoRoot, 'lib'), { skipJiti: false, skipTests: true }),
      ...walk(path.join(repoRoot, 'bin'), { skipJiti: false, skipTests: true }),
      path.join(repoRoot, 'knexfile.js'),
      path.join(repoRoot, 'scripts/migrate-latest.js'),
      path.join(repoRoot, 'scripts/start-server.mjs'),
    ];

    const missing = new Map();
    for (const file of runtimeFiles) {
      for (const pkgName of extractRuntimeBareImports(file)) {
        if (!prodDeps.has(pkgName)) {
          if (!missing.has(pkgName)) missing.set(pkgName, []);
          missing.get(pkgName).push(path.relative(repoRoot, file));
        }
      }
    }

    const problems = [...missing.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([pkgName, files]) => `${pkgName} (imported by ${files.slice(0, 3).join(', ')})`);

    expect(problems).toEqual([]);
  });
});
