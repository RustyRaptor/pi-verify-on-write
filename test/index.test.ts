import { describe, expect, test } from "bun:test";
import { createToolResultHandler, type HandlerDeps } from "../src/index.ts";

type Exec = HandlerDeps["exec"];

function deps(overrides: Partial<HandlerDeps> & { files?: string[] } = {}): {
	deps: HandlerDeps;
	calls: { cmd: string; args: string[]; cwd: string }[];
} {
	const files = new Set(overrides.files ?? []);
	const calls: { cmd: string; args: string[]; cwd: string }[] = [];
	const exec: Exec = async (cmd, args, opts) => {
		calls.push({ cmd, args, cwd: opts.cwd });
		return { stdout: "", stderr: "", code: 0 };
	};
	const base: HandlerDeps = {
		exec,
		exists: (p) => files.has(p),
		readJson: () => null,
		now: () => 1_000,
	};
	return { deps: { ...base, ...overrides, exec: overrides.exec ?? exec }, calls };
}

function event(toolName: string, input: Record<string, unknown>) {
	return {
		type: "tool_result" as const,
		toolCallId: "call-1",
		toolName,
		input,
		content: [{ type: "text" as const, text: "file written" }],
		isError: false,
	};
}

const ctx = { cwd: "/repo" } as any;

describe("tool_result handler", () => {
	test("builds after a Go write and appends the result", async () => {
		const { deps: d, calls } = deps({ files: ["/repo/go.mod"] });
		const handler = createToolResultHandler(d);

		const result = await handler(event("write", { path: "/repo/main.go", content: "package main" }), ctx);

		expect(calls).toHaveLength(1);
		expect(calls[0].cmd).toBe("go");
		expect(calls[0].args).toEqual(["build", "./..."]);
		expect(calls[0].cwd).toBe("/repo");
		expect(result?.content?.length).toBe(2);
		expect(JSON.stringify(result?.content?.[1])).toContain("verify: go build ./... ok");
	});

	test("goes through mise when the project pins a toolchain", async () => {
		const { deps: d, calls } = deps({ files: ["/repo/go.mod", "/repo/mise.toml"] });
		const handler = createToolResultHandler(d);

		await handler(event("write", { path: "/repo/main.go", content: "x" }), ctx);

		expect(calls[0].cmd).toBe("mise");
		expect(calls[0].args).toEqual(["exec", "--", "go", "build", "./..."]);
	});

	test("compiler errors reach the model", async () => {
		const exec: Exec = async () => ({
			stdout: "",
			stderr: "./main.go:46:20: undefined: counts",
			code: 1,
		});
		const { deps: d } = deps({ files: ["/repo/go.mod"], exec });
		const handler = createToolResultHandler(d);

		const result = await handler(event("edit", { path: "/repo/main.go" }), ctx);
		const text = JSON.stringify(result?.content);

		expect(text).toContain("verify: go build ./... failed");
		expect(text).toContain("undefined: counts");
	});

	test("ignores non-source files, other tools and missing toolchains", async () => {
		const { deps: d, calls } = deps({ files: ["/repo/go.mod"] });
		const handler = createToolResultHandler(d);

		expect(await handler(event("write", { path: "/repo/README.md" }), ctx)).toBeUndefined();
		expect(await handler(event("bash", { command: "go build" }), ctx)).toBeUndefined();
		expect(await handler(event("read", { path: "/repo/main.go" }), ctx)).toBeUndefined();
		// No go.mod anywhere above the file: not a Go project we know.
		expect(await handler(event("write", { path: "/tmp/scratch.go" }), ctx)).toBeUndefined();
		expect(calls).toHaveLength(0);
	});

	test("skips TypeScript projects without a tsconfig and Rust without Cargo.toml", async () => {
		const { deps: d, calls } = deps({ files: [] });
		const handler = createToolResultHandler(d);

		expect(await handler(event("write", { path: "/repo/a.ts" }), ctx)).toBeUndefined();
		expect(await handler(event("write", { path: "/repo/a.rs" }), ctx)).toBeUndefined();
		expect(calls).toHaveLength(0);
	});

	test("checks TypeScript when tsconfig.json is present", async () => {
		const { deps: d, calls } = deps({ files: ["/repo/tsconfig.json"] });
		const handler = createToolResultHandler(d);

		await handler(event("write", { path: "/repo/src/a.ts" }), ctx);
		expect(calls[0].cmd).toBe("npx");
		expect(calls[0].args).toEqual(["tsc", "--noEmit"]);
	});

	test("a missing toolchain is not an error for the model", async () => {
		const exec: Exec = async () => {
			throw Object.assign(new Error("spawn go ENOENT"), { code: "ENOENT" });
		};
		const { deps: d } = deps({ files: ["/repo/go.mod"], exec });
		const handler = createToolResultHandler(d);

		expect(await handler(event("write", { path: "/repo/main.go", content: "x" }), ctx)).toBeUndefined();
	});

	test("repeating the same content does not rebuild", async () => {
		const { deps: d, calls } = deps({ files: ["/repo/go.mod"] });
		const handler = createToolResultHandler(d);

		await handler(event("write", { path: "/repo/main.go", content: "package main" }), ctx);
		await handler(event("write", { path: "/repo/main.go", content: "package main" }), ctx);

		expect(calls).toHaveLength(1);
	});

	test("a failed tool call is left alone", async () => {
		const { deps: d, calls } = deps({ files: ["/repo/go.mod"] });
		const handler = createToolResultHandler(d);
		const failed = { ...event("write", { path: "/repo/main.go" }), isError: true };

		expect(await handler(failed, ctx)).toBeUndefined();
		expect(calls).toHaveLength(0);
	});

	test(".pi/verify.json can disable it or replace the command", async () => {
		const { deps: disabledDeps, calls: disabledCalls } = deps({
			files: ["/repo/go.mod", "/repo/.pi/verify.json"],
			readJson: () => ({ disabled: true }),
		});
		await createToolResultHandler(disabledDeps)(event("write", { path: "/repo/main.go" }), ctx);
		expect(disabledCalls).toHaveLength(0);

		const { deps: customDeps, calls: customCalls } = deps({
			files: ["/repo/go.mod", "/repo/.pi/verify.json"],
			readJson: () => ({ command: "go vet ./..." }),
		});
		await createToolResultHandler(customDeps)(event("write", { path: "/repo/main.go" }), ctx);
		expect(customCalls[0].args).toEqual(["vet", "./..."]);
	});
});
