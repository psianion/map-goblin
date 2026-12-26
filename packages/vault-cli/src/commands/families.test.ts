import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { copyFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { PackManifest } from '@dnd/vault-engine';
import { familiesCommand } from './families.js';

const SHIPPED = fileURLToPath(new URL('../../../../canvas/public/packs/gg-demo', import.meta.url));
const PACK = fileURLToPath(new URL('../../../../canvas/tests/fixtures/packs/test-props', import.meta.url));
const TEST_DIR = join(tmpdir(), 'families-cli-test-' + Date.now());

async function manifestIn(dir: string): Promise<string> {
  return (await readdir(dir)).find((f) => /^pack-[0-9a-f]+\.json$/.test(f))!;
}

async function run(dir: string, version: string): Promise<void> {
  await familiesCommand().parseAsync(['-p', dir, '--pack-version', version], { from: 'user' });
}

describe('families command on a copy of a built pack manifest', () => {
  let packFile: string;

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await mkdir(TEST_DIR, { recursive: true });
    packFile = await manifestIn(PACK);
    await copyFile(join(PACK, packFile), join(TEST_DIR, packFile));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(TEST_DIR, { recursive: true, force: true });
  });

  it('writes family on every object entry, sets the version and replaces the manifest', async () => {
    await run(TEST_DIR, '9.9.9');

    const files = await readdir(TEST_DIR);
    expect(files).toHaveLength(1);
    expect(files[0]).not.toBe(packFile);
    const m = JSON.parse(await readFile(join(TEST_DIR, files[0]!), 'utf-8')) as PackManifest;
    expect(m.version).toBe('9.9.9');

    const entries = Object.values(m.entries);
    const objects = entries.filter((e) => e.type === 'object');
    expect(objects).toHaveLength(17);
    expect(objects.every((e) => typeof e.family === 'string' && e.family.length > 0)).toBe(true);

    const sizes = new Map<string, number>();
    for (const e of objects) sizes.set(`${e.set}:${e.family}`, (sizes.get(`${e.set}:${e.family}`) ?? 0) + 1);
    const multi = [...sizes.values()].filter((n) => n >= 2);
    expect(sizes.size).toBe(13);
    expect(multi).toHaveLength(3);
    expect(multi.reduce((s, n) => s + n, 0)).toBe(7);
  });

  it.each([['placeholder', PACK], ['shipped gg-demo', SHIPPED]])('the %s manifest is exactly what the command produces', async (_name, pack) => {
    const onDisk = await manifestIn(pack);
    await rm(join(TEST_DIR, packFile));
    await copyFile(join(pack, onDisk), join(TEST_DIR, onDisk));
    const { version, entries } = JSON.parse(await readFile(join(pack, onDisk), 'utf-8')) as PackManifest;
    expect(Object.values(entries).some((e) => e.type !== 'object' && 'family' in e)).toBe(false);
    await run(TEST_DIR, version);
    expect(await manifestIn(TEST_DIR)).toBe(onDisk);
  });
});
