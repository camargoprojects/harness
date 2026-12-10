import { describe, expect, it } from 'vitest';
import { buildProgram } from '../src/cli/program.js';
import pkg from '../package.json' with { type: 'json' };

describe('orc CLI', () => {
  it('prints the package version with --version', async () => {
    let output = '';
    const program = buildProgram()
      .exitOverride()
      .configureOutput({ writeOut: (s) => (output += s) });

    await expect(program.parseAsync(['node', 'orc', '--version'])).rejects.toMatchObject({
      code: 'commander.version',
    });
    expect(output.trim()).toBe(pkg.version);
  });
});
