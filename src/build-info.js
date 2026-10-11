import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const git = (args) => {
  try {
    return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return '';
  }
};

// Which build this is, shown on the settings page. Docker images get BUILD_VERSION and
// BUILD_COMMIT as build args (their context has no .git); everything else asks git.
// The version comes from `git describe`: "0.1.1" on a tag, "0.1.1+3" three commits after it.
export function buildInfo() {
  const version =
    process.env.BUILD_VERSION ||
    git(['describe', '--tags', '--always', '--dirty'])
      .replace(/^v/, '')
      .replace(/-(\d+)-g[0-9a-f]+/, '+$1') ||
    JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const commit = process.env.BUILD_COMMIT || git(['rev-parse', 'HEAD']);
  return { version, commit };
}
