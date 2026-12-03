// Copies every original file listed in a media inventory CSV from R2 to a local folder.
// Usage: node scripts/backup-media.mjs media-inventory.csv backups/ [bucket=tournament-media]
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';

const [csvPath, outDir = 'backups', bucket = 'tournament-media'] = process.argv.slice(2);
if (!csvPath) throw new Error('Usage: node scripts/backup-media.mjs <inventory.csv> [outDir] [bucket]');
const rows = readFileSync(csvPath, 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split('","').map((c) => c.replace(/^"|"$/g, '')));
let ok = 0;
for (const r of rows) {
  const [id, key, , , , , , , , , status] = r;
  if (status !== 'ready' || !/^[\w/.-]+$/.test(key)) continue;
  const file = join(outDir, key);
  mkdirSync(dirname(file), { recursive: true });
  execFileSync('npx', ['wrangler', 'r2', 'object', 'get', `${bucket}/${key}`, '--file', file, '--remote'], { stdio: 'ignore', shell: process.platform === 'win32' });
  ok++;
  process.stdout.write(`\r${ok} files (${id})`);
}
console.log(`\nBacked up ${ok} originals to ${outDir}. Keep the inventory CSV with them — it maps files to media records.`);
