// Builds the table's sound files from a set folder: every entry of the set's licences.json
// is encoded to MP3 (music 128 kbps stereo, loops and one-shots 96 kbps mono), named by
// content hash, and listed in canvas/public/sounds/index.json. Rerunnable; the old files of
// each id are removed first.
//
//   node scripts/sound-pack.mjs <set folder>
//
// Each licences.json entry needs `id`, `kind` ('music' | 'loop' | 'once'), `file`, `title`,
// `author`, `licence` and `source_page`; `name`, when present, is the title the table shows.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'canvas', 'public', 'sounds');
const KINDS = ['music', 'loop', 'once'];

const set = process.argv[2];
if (!set) {
  console.error('usage: node scripts/sound-pack.mjs <set folder>');
  process.exit(1);
}
const entries = JSON.parse(readFileSync(join(set, 'licences.json'), 'utf8'));

mkdirSync(OUT, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'sound-pack-'));
const sounds = [];
try {
  for (const e of entries) {
    if (!e.id || !KINDS.includes(e.kind)) throw new Error(`${e.file}: needs an id and a kind of ${KINDS.join(', ')}`);
    const encoded = join(tmp, `${e.id}.mp3`);
    const channels = e.kind === 'music' ? ['-ac', '2', '-b:a', '128k'] : ['-ac', '1', '-b:a', '96k'];
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(set, e.file), '-map', '0:a', '-map_metadata', '-1', '-codec:a', 'libmp3lame', ...channels, encoded]);
    const bytes = readFileSync(encoded);
    const file = `${e.id}-${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}.mp3`;
    for (const old of readdirSync(OUT)) if (old.startsWith(`${e.id}-`) && old.endsWith('.mp3')) rmSync(join(OUT, old));
    writeFileSync(join(OUT, file), bytes);
    const seconds = Number(
      execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', encoded], { encoding: 'utf8' }).trim(),
    );
    sounds.push({
      id: e.id,
      title: e.name ?? e.title,
      kind: e.kind,
      file,
      seconds: Math.round(seconds * 100) / 100,
      author: e.author,
      licence: e.licence,
      source: e.source_page,
    });
    console.log(`${file}  ${(bytes.length / 1e6).toFixed(2)} MB  ${seconds.toFixed(1)} s`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
writeFileSync(join(OUT, 'index.json'), `${JSON.stringify({ version: 1, sounds }, null, 2)}\n`);
console.log(`wrote ${sounds.length} sounds to canvas/public/sounds/index.json`);
