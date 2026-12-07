import { Command } from 'commander';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PackManifestSchema, rewriteManifest, traceFootprints, withFootprints } from '@dnd/vault-engine';

export function footprintsCommand(): Command {
  return new Command('footprints')
    .description("Trace every prop's painted outline from a built pack's art and write it as footprint.poly (manifest only, no re-encode)")
    .requiredOption('-p, --pack <dir>', 'Built pack directory (holds pack-*.json and its images)')
    // Same as families: no short flag, so it never reads as the root -V/--version.
    .requiredOption('--pack-version <semver>', 'Version to stamp on the new manifest')
    .action(async (opts: { pack: string; packVersion: string }) => {
      try {
        const names = (await readdir(opts.pack)).filter((f) => /^pack-[0-9a-f]+\.json$/.test(f));
        if (names.length !== 1) throw new Error(`Expected exactly one pack-*.json in ${opts.pack}, found ${names.length}`);
        const manifest = PackManifestSchema.parse(JSON.parse(await readFile(join(opts.pack, names[0]!), 'utf-8')));
        const report = await traceFootprints(opts.pack, manifest);
        // A prop whose picture is not in the folder would be written without its outline: stop instead.
        if (report.missing.length > 0) {
          throw new Error(`Nothing written: ${report.missing.length} prop pictures are not in ${opts.pack}: ${report.missing.join(', ')}`);
        }
        const file = await rewriteManifest(opts.pack, (m) => withFootprints(m, report.polys), opts.packVersion);
        const empty = report.empty.length > 0 ? `; ${report.empty.length} with nothing opaque left as they were (${report.empty.join(', ')})` : '';
        console.log(`Wrote ${file} v${opts.packVersion}: ${report.polys.size} props traced${empty}`);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });
}
