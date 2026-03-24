# Contributing to Claude Code Symphony

## Setup

```bash
git clone https://github.com/jnakano/claude-code-symphony.git
cd claude-code-symphony
pnpm install
```

## Development

```bash
pnpm run build              # Compile TypeScript
pnpm exec tsc --noEmit      # Typecheck only
pnpm exec vitest run        # Run unit tests

# Integration tests (requires claude CLI + LINEAR_API_KEY)
SYMPHONY_LIVE_TEST=1 pnpm exec vitest run tests/integration
```

## Code Organization

The codebase is organized into strict layers with one-way dependencies. See [ARCHITECTURE.md](ARCHITECTURE.md) for the full component map and [CLAUDE.md](CLAUDE.md) for module-level details and conventions.

Key rules:
- Each layer lives in its own `src/<layer>/` directory
- Dependency direction: `orchestrator -> {tracker, workspace, agent} -> config`
- No circular imports across layers
- `src/mcp/` is never imported by other layers (it runs as a separate process)

## Pull Request Guidelines

Before submitting a PR:

1. **Typecheck passes**: `pnpm exec tsc --noEmit`
2. **All tests pass**: `pnpm exec vitest run`
3. **Coverage stays above 80%** for lines, functions, and branches
4. **Follow existing conventions** (see [CLAUDE.md](CLAUDE.md)):
   - Files use `camelCase.ts`; classes use `PascalCase`; functions use `camelCase`
   - Tests mirror source paths: `src/config/loader.ts` -> `tests/unit/config/loader.test.ts`
   - Use Pino for logging, not `console.log`
   - Never expose `LINEAR_API_KEY` in prompts, logs, or agent-readable files

## Design Decisions

See [SPEC-DEVIATIONS.md](SPEC-DEVIATIONS.md) for the rationale behind all 9 design deviations from the original Symphony spec. Understanding these will help you make changes that align with the project's architectural choices.
