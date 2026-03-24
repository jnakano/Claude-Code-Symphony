import { describe, test, expect, vi, afterEach } from 'vitest';
import type { OrchestratorState } from '../../../src/orchestrator/index.js';

describe('TuiController', () => {
  const originalWrite = process.stdout.write;
  const originalSetInterval = globalThis.setInterval;

  afterEach(() => {
    process.stdout.write = originalWrite;
    globalThis.setInterval = originalSetInterval;
    vi.restoreAllMocks();
  });

  test('start() writes alternate screen enter, stop() writes exit', async () => {
    const writes: string[] = [];
    process.stdout.write = vi.fn((chunk: string | Uint8Array) => {
      if (typeof chunk === 'string') writes.push(chunk);
      return true;
    }) as any;

    // Mock setInterval to not actually run
    globalThis.setInterval = vi.fn().mockReturnValue(1) as any;

    const getState = (): OrchestratorState => ({
      running: [], retryQueue: [],
      totalInputTokens: 0, totalOutputTokens: 0, uptimeMs: 0,
    });

    // Dynamic import to pick up mocks
    const { TuiController } = await import('../../../src/tui/controller.js');
    const controller = new TuiController(getState);

    controller.start();
    controller.stop();

    // Check alternate screen enter code was written
    expect(writes.some((w) => w.includes('\x1b[?1049h'))).toBe(true);
    // Check alternate screen exit code was written
    expect(writes.some((w) => w.includes('\x1b[?1049l'))).toBe(true);
    // Check cursor hide
    expect(writes.some((w) => w.includes('\x1b[?25l'))).toBe(true);
    // Check cursor show
    expect(writes.some((w) => w.includes('\x1b[?25h'))).toBe(true);
  });

  test('setInterval called with 1000 ms', async () => {
    process.stdout.write = vi.fn().mockReturnValue(true) as any;
    const mockSetInterval = vi.fn().mockReturnValue(1);
    globalThis.setInterval = mockSetInterval as any;

    const getState = (): OrchestratorState => ({
      running: [], retryQueue: [],
      totalInputTokens: 0, totalOutputTokens: 0, uptimeMs: 0,
    });

    const { TuiController } = await import('../../../src/tui/controller.js');
    const controller = new TuiController(getState);
    controller.start();

    expect(mockSetInterval).toHaveBeenCalledWith(expect.any(Function), 1000);

    controller.stop();
  });
});
