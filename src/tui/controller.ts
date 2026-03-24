import type { OrchestratorState } from '../orchestrator/index.js';
import { renderState } from './renderer.js';

export class TuiController {
  private getState: () => OrchestratorState;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private resizeHandler: (() => void) | null = null;
  private keyHandler: ((key: string) => void) | null = null;
  private detailMode = false;

  constructor(getState: () => OrchestratorState) {
    this.getState = getState;
  }

  start(): void {
    // Enter alternate screen
    process.stdout.write('\x1b[?1049h');
    // Hide cursor
    process.stdout.write('\x1b[?25l');

    // Bind SIGWINCH for resize
    this.resizeHandler = () => this.refresh();
    process.on('SIGWINCH', this.resizeHandler);

    // Enable keystroke capture when running in a real TTY
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.setEncoding('utf8');
      this.keyHandler = (key: string) => {
        if (key === 'd' || key === 'D') {
          this.detailMode = !this.detailMode;
          this.refresh();
        } else if (key === '\u0003') {
          // Ctrl+C — clean exit
          this.stop();
          process.exit(0);
        }
      };
      process.stdin.on('data', this.keyHandler);
    }

    // Start refresh interval at 1000 ms
    this.intervalId = setInterval(() => this.refresh(), 1000);

    // Initial render
    this.refresh();
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    if (this.resizeHandler) {
      process.removeListener('SIGWINCH', this.resizeHandler);
      this.resizeHandler = null;
    }

    if (this.keyHandler) {
      process.stdin.removeListener('data', this.keyHandler);
      this.keyHandler = null;
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(false);
      }
    }

    // Show cursor
    process.stdout.write('\x1b[?25h');
    // Exit alternate screen
    process.stdout.write('\x1b[?1049l');
  }

  refresh(): void {
    const state = this.getState();
    const width = process.stdout.columns ?? 80;
    const output = renderState(state, width, this.detailMode);
    // Move to top-left and clear
    process.stdout.write('\x1b[H\x1b[2J');
    process.stdout.write(output);
  }
}
