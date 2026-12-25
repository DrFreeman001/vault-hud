import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const launchScript = path.resolve(__dirname, '..', 'scripts', 'launch-bar.ps1');

describe('launch-bar.ps1 window matching', () => {
  it.skipIf(process.platform !== 'win32')(
    'rejects browser tabs and wrong PIDs while accepting only the dedicated VAULT-HUD floating bar window',
    () => {
      const output = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launchScript, '-SelfTest'],
        { encoding: 'utf8', timeout: 15_000 },
      );
      expect(output).toContain('SELFTEST_OK');
    },
  );
});
