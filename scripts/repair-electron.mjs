// Finishes the install of Electron where its own install script stopped half way: under newer
// Node versions the zip library it unpacks with ends before it is done, without an error, and
// leaves part of the app and no path.txt ("Electron uninstall"). This unpacks the same zip (from
// Electron's download cache) with the system's own tool. It never fails an install: at worst it
// says what to do.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const electron = join(root, 'node_modules/electron');
if (!existsSync(join(electron, 'package.json')) || process.env.ELECTRON_SKIP_BINARY_DOWNLOAD)
  process.exit(0);

const { version } = JSON.parse(readFileSync(join(electron, 'package.json'), 'utf8'));
const platform = process.env.npm_config_platform || process.platform;
const arch = process.env.npm_config_arch || process.arch;
const executable =
  platform === 'darwin' || platform === 'mas'
    ? 'Electron.app/Contents/MacOS/Electron'
    : platform === 'win32'
      ? 'electron.exe'
      : 'electron';
const dist = join(electron, 'dist');

const installed = () => {
  try {
    return (
      readFileSync(join(dist, 'version'), 'utf8').trim().replace(/^v/, '') === version &&
      readFileSync(join(electron, 'path.txt'), 'utf8') === executable &&
      existsSync(join(dist, executable))
    );
  } catch {
    return false;
  }
};

if (!installed()) {
  try {
    // The zip Electron downloaded (from the cache: no download when it is there).
    const require = createRequire(join(electron, 'install.js'));
    const { downloadArtifact } = require('@electron/get');
    const zip = await downloadArtifact({
      version,
      artifactName: 'electron',
      platform,
      arch,
      // (Where Electron's own install keeps it, if that is set.)
      cacheRoot: process.env.electron_config_cache,
    });
    rmSync(dist, { recursive: true, force: true });
    mkdirSync(dist, { recursive: true });
    // (The system's tools keep the links inside the macOS app.)
    if (process.platform === 'win32') execFileSync('tar', ['-xf', zip, '-C', dist]);
    else execFileSync('unzip', ['-q', '-o', zip, '-d', dist]);
    if (existsSync(join(dist, 'electron.d.ts')))
      renameSync(join(dist, 'electron.d.ts'), join(electron, 'electron.d.ts'));
    writeFileSync(join(electron, 'path.txt'), executable);
    if (!installed()) throw new Error('still incomplete after unpacking');
    console.log(`[repair-electron] Electron ${version} unpacked again (its install had stopped).`);
  } catch (e) {
    console.warn(
      `[repair-electron] Electron ${version} is not completely installed and could not be ` +
        `unpacked again (${e instanceof Error ? e.message : e}). Try: node node_modules/electron/install.js`,
    );
  }
}
