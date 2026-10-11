// Writes public/build-info.json so a packaged client (desktop, Android, frontend image)
// knows which build it is. Run before packaging; see .github/workflows/build.yml.
import { writeFileSync } from 'node:fs';
import { buildInfo } from './build-info.js';

const info = buildInfo();
writeFileSync(new URL('../public/build-info.json', import.meta.url), JSON.stringify(info) + '\n');
console.log(`build-info.json: ${info.version} (${info.commit || 'no commit'})`);
