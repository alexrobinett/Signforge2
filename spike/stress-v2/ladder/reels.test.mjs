// The video track asks MediaCapabilities about each HEVC reel's own codec string: node --test spike/stress-v2/ladder/
// Needs the media (sh scripts/stress-v2-media.sh); without it the test is skipped.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const here = new URL('.', import.meta.url);
const ladder = readFileSync(new URL('ladder.js', here), 'utf8');
const sums = Object.fromEntries(
  readFileSync(new URL('media.sha256', here), 'utf8')
    .trim()
    .split('\n')
    .map((l) => l.split(/\s+/).reverse()),
);

// RFC 6381's string for an HEVC track, from its hvcC box (ISO/IEC 14496-15): hvc1.<profile>.<compatibility flags,
// bit-reversed, in hex>.<tier><level>.<constraint bytes in hex, trailing zeros dropped>.
const hvc1 = (file) => {
  const i = file.indexOf('hvcC') + 4;
  const tier = (file[i + 1] >> 5) & 1 ? 'H' : 'L';
  const flags = file.readUInt32BE(i + 2);
  let reversed = 0;
  for (let b = 0; b < 32; b++) reversed |= ((flags >>> b) & 1) << (31 - b);
  const constraint = [...file.subarray(i + 6, i + 12)];
  while (constraint.length > 1 && constraint.at(-1) === 0) constraint.pop();
  const hex = constraint.map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join('.');
  return `hvc1.${file[i + 1] & 0x1f}.${(reversed >>> 0).toString(16).toUpperCase()}.${tier}${file[i + 12]}.${hex}`;
};

for (const reel of ['hevc-2160p30', 'hevc-2160p60']) {
  const path = new URL(`media/${reel}.mp4`, here);
  test(`${reel}: the probe asks about the reel's own profile and level`, { skip: !existsSync(path) && 'no media' }, () => {
    const file = readFileSync(path);
    assert.equal(createHash('sha256').update(file).digest('hex'), sums[`${reel}.mp4`], 'not the reel media.sha256 names');
    assert.equal(ladder.match(new RegExp(`'${reel}': \\['([^']+)'`))[1], hvc1(file));
  });
}
