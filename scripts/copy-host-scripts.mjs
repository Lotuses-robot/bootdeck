import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const scriptCopies = [
  { source: join(projectRoot, 'src', 'host', 'scripts'), destination: join(projectRoot, 'dist', 'host', 'scripts') },
  { source: join(projectRoot, 'src', 'execute', 'Job.ps1'), destination: join(projectRoot, 'dist', 'execute', 'Job.ps1') },
];

for (const copy of scriptCopies) {
  mkdirSync(dirname(copy.destination), { recursive: true });
  cpSync(copy.source, copy.destination, { recursive: true });
  process.stdout.write(`copied ${copy.source} to ${copy.destination}\n`);
}
