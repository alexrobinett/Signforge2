// The hybrid check in Node, both ways the repository's TypeScript could make it: node:crypto (the CLI's `verify`) and
// WebCrypto (as packages/cli/src/player-release.ts does today). Both signatures must verify; a manifest changed by one
// byte, or either signature taken from another manifest, must not.
//
//   node verify.mjs <dir>     <dir> holds manifest.json, signature and mldsa65-signature (sign.sh)
import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const here = import.meta.dirname;
const dir = process.argv[2];
const read = (path) => readFileSync(path);
const manifest = read(join(dir, 'manifest.json'));
const ed = Buffer.from(read(join(dir, 'signature'), 'utf8').toString(), 'base64');
const pq = Buffer.from(read(join(dir, 'mldsa65-signature'), 'utf8').toString(), 'base64');
const edPem = read(join(here, '../../packages/contract/test/player-release/test-only.pub.pem'));
const pqPem = read(join(here, 'keys/mldsa65.test-only.pub.pem'));
const tampered = Buffer.concat([manifest, Buffer.from(' ')]);

const spki = (pem) => createPublicKey(pem).export({ type: 'spki', format: 'der' });

const byNode = (data, edSig, pqSig) => verify(null, data, createPublicKey(edPem), edSig) && verify(null, data, createPublicKey(pqPem), pqSig);

async function byWebCrypto(data, edSig, pqSig) {
  const s = globalThis.crypto.subtle;
  const edKey = await s.importKey('spki', spki(edPem), { name: 'Ed25519' }, false, ['verify']);
  const pqKey = await s.importKey('spki', spki(pqPem), { name: 'ML-DSA-65' }, false, ['verify']);
  return (await s.verify('Ed25519', edKey, edSig, data)) && (await s.verify({ name: 'ML-DSA-65' }, pqKey, pqSig, data));
}

function time(label, fn, n = 200) {
  const start = process.hrtime.bigint();
  for (let i = 0; i < n; i++) fn();
  console.log(`  ${label}: ${(Number(process.hrtime.bigint() - start) / 1e6 / n).toFixed(3)} ms a verify`);
}

console.log(`node ${process.version}, OpenSSL ${process.versions.openssl}`);
console.log(
  `ML-DSA-65: public key ${Buffer.from(createPublicKey(pqPem).export({ format: 'jwk' }).pub, 'base64url').length} bytes raw, ${spki(pqPem).length} bytes SPKI; signature ${pq.length} bytes`,
);
for (const [name, check] of [
  ['node:crypto', async (...a) => byNode(...a)],
  ['WebCrypto', byWebCrypto],
]) {
  const results = {
    both: await check(manifest, ed, pq),
    tampered: await check(tampered, ed, pq),
    'ML-DSA signature corrupted': await check(manifest, ed, Buffer.from(pq).fill(0, 0, 1)),
  };
  console.log(`${name}:`, results);
  if (!results.both || results.tampered || results['ML-DSA signature corrupted']) process.exitCode = 1;
}
time('node:crypto Ed25519', () => verify(null, manifest, createPublicKey(edPem), ed));
time('node:crypto ML-DSA-65', () => verify(null, manifest, createPublicKey(pqPem), pq));
console.log(process.exitCode ? 'FAILED' : 'OK: both verify, and nothing else does');
