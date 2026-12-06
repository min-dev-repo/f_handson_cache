# AGENTS.md

TypeScript ESM project (`"type": "module"`), managed with pnpm. Source lives in `src/`.

## Commands
- Install: `pnpm install`
- Type check: `pnpm typecheck` (`tsc --noEmit`, strict mode with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`)
- Lint: `pnpm lint` (ESLint with typescript-eslint)
- Test: `pnpm test` (Vitest, runs `src/**/*.test.ts`); `pnpm test:watch` for watch mode

## Rules
- Before finishing a change, run `pnpm typecheck`, `pnpm lint`, and `pnpm test`, and make sure all three pass. Stop at the first failure: chain with `&&` in POSIX shells, or check `$LASTEXITCODE` after each step in Windows PowerShell 5.1 (for example `pnpm typecheck; if ($LASTEXITCODE -eq 0) { pnpm lint }; if ($LASTEXITCODE -eq 0) { pnpm test }`).
- Put tests next to the code they test, named `*.test.ts`.
- Do not add runtime dependencies without a clear need; dev tooling is TypeScript, ESLint, and Vitest only.

## Code rules
- Keep `tsconfig` strictness (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). No `any`, no `@ts-ignore`, no unchecked non-null `!`.
- Fail closed: validate every external input (options, keys, timestamps) at the boundary. Reject non-integers, `NaN`, `Infinity`, negatives, and wrong types with a thrown error or a denied result, never a silent default.
- Treat string keys as untrusted: use `Map` (not plain objects) so `"__proto__"`, `"constructor"`, and `"toString"` are safe.
- Bound memory: prune expired state so many one-off keys cannot leak.

## Tests
- Keep tests deterministic: pass explicit time or use `vi.useFakeTimers()`, never the real clock.
- Cover boundaries: exactly at the limit, limit + 1, and timestamps at `window - 1`, `window`, and `window + 1`.
- Cover invalid inputs and edge cases: `0`, negatives, fractions, `NaN`, `Infinity`, empty and prototype-named keys, and time moving backwards.
