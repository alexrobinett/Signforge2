// The API's check of a release, in workerd: WebCrypto as apps/api/src/releases verifies Ed25519 today, plus ML-DSA-65,
// and node:crypto under nodejs_compat. POST the manifest's bytes; the signatures and keys come in headers, base64.
import { createPublicKey, verify } from 'node:crypto';

const bytes = (b64) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));

async function webCrypto(name, spki, signature, data) {
  try {
    const key = await crypto.subtle.importKey('spki', bytes(spki), { name }, false, ['verify']);
    return { ok: await crypto.subtle.verify({ name }, key, bytes(signature), data) };
  } catch (err) {
    return { error: `${err.name}: ${err.message}` };
  }
}

function nodeCrypto(spki, signature, data) {
  try {
    const key = createPublicKey({ key: Buffer.from(bytes(spki)), format: 'der', type: 'spki' });
    // workerd names no type for an ML-DSA key (''), though it verifies with one: see README.
    return { ok: verify(null, data, key, bytes(signature)), type: key.asymmetricKeyType };
  } catch (err) {
    return { error: `${err.name}: ${err.message}` };
  }
}

export default {
  async fetch(request) {
    const data = new Uint8Array(await request.arrayBuffer());
    const h = (name) => request.headers.get(name) ?? '';
    return Response.json({
      webCrypto: {
        ed25519: await webCrypto('Ed25519', h('x-ed25519-key'), h('x-ed25519-signature'), data),
        mldsa65: await webCrypto('ML-DSA-65', h('x-mldsa65-key'), h('x-mldsa65-signature'), data),
      },
      nodeCrypto: {
        ed25519: nodeCrypto(h('x-ed25519-key'), h('x-ed25519-signature'), data),
        mldsa65: nodeCrypto(h('x-mldsa65-key'), h('x-mldsa65-signature'), data),
      },
    });
  },
};
