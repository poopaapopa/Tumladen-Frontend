import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// Load the production module, replacing only its external dependencies. This
// keeps the regression tests independent of browsers and bundler aliases.
export function loadTypescriptModule(relativePath, { mocks = {}, globals = {} } = {}) {
  const source = readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: relativePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const module = { exports: {} };
  vm.runInNewContext(outputText, {
    console,
    ...globals,
    module,
    exports: module.exports,
    require(specifier) {
      if (Object.hasOwn(mocks, specifier)) return mocks[specifier];
      throw new Error(`Missing mock for ${specifier} in ${relativePath}`);
    },
  }, { filename: relativePath });
  return module.exports;
}
