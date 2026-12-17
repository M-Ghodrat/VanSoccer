import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const requireFromAdmin = createRequire(require.resolve('firebase-admin/auth'));
const packagePath = requireFromAdmin.resolve('jwks-rsa/package.json');
const { version } = JSON.parse(readFileSync(packagePath, 'utf8'));
if (version !== '4.1.0') {
  throw new Error(`Review the Lambda compatibility patch for jwks-rsa ${version}.`);
}

// Lambda disables require(ESM). Load jose only when either handler needs it.
for (const [file, before, after] of [
  ['utils.js', 'async function retrieveSigningKeys(jwks) {',
    "async function retrieveSigningKeys(jwks) {\n  const jose = await import('jose');"],
  ['integrations/passport.js', 'return function secretProvider(req, rawJwtToken, cb) {\n    let decoded;\n    try {',
    "return async function secretProvider(req, rawJwtToken, cb) {\n    let decoded;\n    try {\n      const jose = await import('jose');"],
]) {
  const sourcePath = join(dirname(packagePath), 'src', file);
  const source = readFileSync(sourcePath, 'utf8').replace(/\r\n/g, '\n');
  if (source.includes(after)) continue;
  const eagerRequire = "const jose = require('jose');\n";
  if (!source.includes(eagerRequire) || !source.includes(before)) {
    throw new Error(`Could not apply the jwks-rsa Lambda compatibility patch to ${file}.`);
  }
  writeFileSync(sourcePath, source.replace(eagerRequire, '').replace(before, after));
}
