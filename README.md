# pi-verify-on-write

A [Pi](https://pi.dev) extension that runs the project's build or type check **immediately after the agent writes a source file**, and appends the result to that tool call's output. The model sees its own compile error in the same turn instead of discovering it three edits later.

> **Looking for this feature? Use [pi-lens](https://github.com/apmantza/pi-lens) first.** It is the mature
> implementation of "give the agent feedback right after it edits": language-server diagnostics, linters,
> formatters and type checks, injected into the edit's tool result plus turn-end advisories.
>
> ```sh
> pi install npm:pi-lens
> ```
>
> Keep reading only if you want a single, dependency-free check (one `go build`, `cargo check` or `tsc`) with no
> language server at all.

## Relationship to pi-lens

| | [pi-lens](https://github.com/apmantza/pi-lens) | this extension |
| --- | --- | --- |
| Feedback source | LSP (`gopls`, `rust-analyzer`, `tsserver`) plus linters and formatters | one build/type-check command per language |
| Precision | file:line diagnostics, unused symbols, style, type coverage | compiler and type-checker errors only |
| Cost | starts language servers, needs Node ≥ 22.19 and pi ≥ 0.86.1 | one process per write, ~200 ms for a small Go module |
| Setup | none for the defaults; optional per-project config | none; optional `.pi/verify.json` |
| Size | a full package with dependencies and skills | two source files, no dependencies |
| Turn-end gate | yes, advisories and a blocking summary | no — only the tool result of the edit |

Use pi-lens for everyday coding, especially in TypeScript, Rust or Python. Use this one when there is no language
server to start (a fresh checkout in CI, a container without `gopls`, a project whose checker is a one-line
command), or when you want the check to be exactly one command you can predict and time.

Built because small models edit faster than they build. Measured on a 4B local model doing a small Go task: 8 file edits against 3 build commands, ending with a tree that did not compile. Writes were "successful" every time, so nothing in the transcript told the model it was broken.

## What this one does

```
write main.go          -> tool result: "file written"
                          verify: mise exec -- go build ./... failed
                          ./main.go:6:23: undefined: missingValue
```

- Triggers on `write` and `edit` for `.go`, `.rs`, `.ts`, `.tsx`.
- Finds the project root by walking up to `go.mod`, `Cargo.toml` or `tsconfig.json`. No marker, no run.
- Runs through `mise exec --` when the project has a `mise.toml`, so the pinned toolchain is used.
- Appends the **tail** of the output (where compiler errors live), truncated to 1200 characters.
- Skips repeats: the same file with the same content inside a 10 s window does not rebuild.
- A failed tool call is left untouched, and a missing toolchain is silent — the extension never blames an edit for it.

## Install

You only need one of the two — if pi-lens is installed, this extension is redundant in projects with a language server.

Load it for one session:

```sh
pi --extension ~/Projects/pi-verify-on-write/src/index.ts
```

Or make it permanent by linking it into the agent directory:

```sh
ln -s ~/Projects/pi-verify-on-write/src/index.ts ~/.pi/agent/extensions/verify-on-write.ts
```

Pi uses jiti, so the TypeScript runs without a build step. A `/verify-on-write` command reports that it is active.

## Configure

Optional, at the project root (`<root>/.pi/verify.json` or `<cwd>/.pi/verify.json`):

```json
{
  "command": "go vet ./...",
  "maxOutputChars": 800,
  "disabled": false
}
```

| Language | Default command |
| --- | --- |
| Go | `go build ./...` |
| Rust | `cargo check -q` |
| TypeScript | `npx tsc --noEmit` |

## Test

```sh
bun test
```

36 tests, written before the implementation: language detection, which tools and paths trigger, argv resolution with and without mise, output truncation to the tail, throttling by content, missing toolchain, `isError` pass-through, and `.pi/verify.json` overrides. `src/core.ts` is pure and takes no pi imports, so the rules are tested without a session; `test/index.test.ts` drives the handler through a fake runtime.

## Limits

- One command per write. Projects where a check is slow (large Rust workspaces) should use `command` to pick something cheaper.
- No debounce across parallel writes: two files written in one turn run the check twice, throttled only by content.
- `.ts` checks need `tsconfig.json`; a single-file script in an unmarked directory is ignored.
- The check output is appended to the tool result, so it costs context — that is why it is truncated.

## Alternatives worth knowing

- [pi-lens](https://github.com/apmantza/pi-lens) — the full answer: LSP, linters, formatters, advisories. Start here.
- [pi-simplify](https://www.npmjs.com/package/pi-simplify) — reviews recently changed code for clarity rather than correctness.
- Pi's own [extension examples](https://github.com/earendil-works/pi/tree/main/examples/extensions) — `dirty-repo-guard.ts`, `auto-commit-on-exit.ts` and `git-checkpoint.ts` show the same `tool_result` and lifecycle hooks this extension uses.

There is no built-in Pi setting for post-edit verification: `settings.md` covers models, tools, sessions and display
only. The built-in building blocks are the extension events `tool_result` (patch a tool's output) and
`agent_before_settle` / `turn_end` (a definition-of-done gate that may chain one more model request).

## License

MIT
