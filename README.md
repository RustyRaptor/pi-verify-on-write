# pi-verify-on-write

A [Pi](https://pi.dev) extension that runs the project's build or type check **immediately after the agent writes a source file**, and appends the result to that tool call's output. The model sees its own compile error in the same turn instead of discovering it three edits later.

Built because small models edit faster than they build. Measured on a 4B local model doing a small Go task: 8 file edits against 3 build commands, ending with a tree that did not compile. Writes were "successful" every time, so nothing in the transcript told the model it was broken.

## What it does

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

## License

MIT
