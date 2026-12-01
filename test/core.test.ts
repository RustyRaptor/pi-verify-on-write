import { describe, expect, test } from "bun:test";
import {
	Throttle,
	detectLanguage,
	formatVerifyBlock,
	resolveCommand,
	shouldVerify,
	truncate,
} from "../src/core.ts";

describe("detectLanguage", () => {
	test.each([
		["main.go", "go"],
		["internal/app/store.go", "go"],
		["src/lib.rs", "rust"],
		["src/index.ts", "ts"],
		["web/app.tsx", "ts"],
		["README.md", null],
		["Makefile", null],
		["", null],
	])("%s -> %s", (path, want) => {
		expect(detectLanguage(path)).toBe(want as any);
	});
});

describe("shouldVerify", () => {
	test("write to a Go file verifies", () => {
		expect(shouldVerify("write", { path: "/p/main.go" })).toBe(true);
	});
	test("edit to a Rust file verifies", () => {
		expect(shouldVerify("edit", { path: "/p/lib.rs" })).toBe(true);
	});
	test("non-source file does not verify", () => {
		expect(shouldVerify("write", { path: "/p/README.md" })).toBe(false);
	});
	test("bash and read never verify", () => {
		expect(shouldVerify("bash", { command: "go build ./..." })).toBe(false);
		expect(shouldVerify("read", { path: "/p/main.go" })).toBe(false);
	});
	test("missing path does not verify", () => {
		expect(shouldVerify("write", {})).toBe(false);
	});
});

describe("resolveCommand", () => {
	test("plain go build when there is no mise config", () => {
		expect(resolveCommand("go", { hasMiseConfig: false, cwd: "/p" })).toEqual([
			"go",
			"build",
			"./...",
		]);
	});
	test("goes through mise when mise.toml exists", () => {
		expect(resolveCommand("go", { hasMiseConfig: true, cwd: "/p" })).toEqual([
			"mise",
			"exec",
			"--",
			"go",
			"build",
			"./...",
		]);
	});
	test("rust and ts map to their checkers", () => {
		expect(resolveCommand("rust", { hasMiseConfig: false, cwd: "/p" })).toEqual([
			"cargo",
			"check",
			"-q",
		]);
		expect(resolveCommand("ts", { hasMiseConfig: false, cwd: "/p" })).toEqual([
			"npx",
			"tsc",
			"--noEmit",
		]);
	});
	test("an override command replaces the default, mise included", () => {
		expect(
			resolveCommand("go", {
				hasMiseConfig: true,
				cwd: "/p",
				override: "go vet ./...",
			}),
		).toEqual(["mise", "exec", "--", "go", "vet", "./..."]);
	});
	test("overrides are split on whitespace and keep quoted phrases together", () => {
		expect(
			resolveCommand("go", {
				hasMiseConfig: false,
				cwd: "/p",
				override: "go build -o 'bin/app name' ./cmd/app",
			}),
		).toEqual(["go", "build", "-o", "bin/app name", "./cmd/app"]);
	});
});

describe("truncate", () => {
	test("short output is untouched", () => {
		expect(truncate("ok", 10)).toBe("ok");
	});
	test("long output keeps the tail and states what was dropped", () => {
		const out = truncate("a".repeat(100), 20);
		expect(out.endsWith("a".repeat(20))).toBe(true);
		expect(out.startsWith("… 80 earlier chars dropped")).toBe(true);
	});
});

describe("formatVerifyBlock", () => {
	test("success is one line", () => {
		expect(
			formatVerifyBlock({ ok: true, command: "go build ./...", output: "" }),
		).toBe("verify: go build ./... ok");
	});
	test("failure carries the command and the tail of the output", () => {
		const block = formatVerifyBlock({
			ok: false,
			command: "go build ./...",
			output: "./main.go:46:20: undefined: counts",
		});
		expect(block).toContain("verify: go build ./... failed");
		expect(block).toContain("undefined: counts");
	});
});

describe("Throttle", () => {
	test("same file and same content does not run twice", () => {
		const t = new Throttle(10_000);
		expect(t.allows("/p/main.go", "a", 1000)).toBe(true);
		expect(t.allows("/p/main.go", "a", 1500)).toBe(false);
	});
	test("changed content runs again", () => {
		const t = new Throttle(10_000);
		expect(t.allows("/p/main.go", "a", 1000)).toBe(true);
		expect(t.allows("/p/main.go", "b", 1500)).toBe(true);
	});
	test("a different file runs even with the same content", () => {
		const t = new Throttle(10_000);
		expect(t.allows("/p/main.go", "a", 1000)).toBe(true);
		expect(t.allows("/p/other.go", "a", 1500)).toBe(true);
	});
	test("the same content runs again after the window expires", () => {
		const t = new Throttle(1000);
		expect(t.allows("/p/main.go", "a", 1000)).toBe(true);
		expect(t.allows("/p/main.go", "a", 2500)).toBe(true);
	});
});
