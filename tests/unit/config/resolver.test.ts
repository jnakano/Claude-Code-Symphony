import { describe, test, expect } from 'vitest';
import os from 'node:os';
import { expandPath } from '../../../src/config/resolver.js';

describe('expandPath', () => {
  test('~/foo resolves to <homedir>/foo', () => {
    expect(expandPath('~/foo')).toBe(`${os.homedir()}/foo`);
  });

  test('$HOME/bar resolves to env HOME value', () => {
    const home = process.env.HOME;
    expect(home).toBeDefined();
    expect(expandPath('$HOME/bar')).toBe(`${home}/bar`);
  });

  test('$UNDEFINED_XYZ/baz returns $UNDEFINED_XYZ/baz unchanged', () => {
    delete process.env.UNDEFINED_XYZ;
    expect(expandPath('$UNDEFINED_XYZ/baz')).toBe('$UNDEFINED_XYZ/baz');
  });
});
