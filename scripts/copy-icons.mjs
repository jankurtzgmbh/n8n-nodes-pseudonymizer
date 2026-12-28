import { cpSync, readdirSync } from 'node:fs';
for (const dir of readdirSync('nodes')) {
  for (const f of readdirSync(`nodes/${dir}`)) {
    if (f.endsWith('.svg') || f.endsWith('.png')) cpSync(`nodes/${dir}/${f}`, `dist/nodes/${dir}/${f}`);
  }
}
