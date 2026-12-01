/**
 * pi-verify-on-write
 *
 * After the agent writes or edits a source file, run the project's build or
 * type check once and append the result to that tool's output. The model sees
 * compile errors in the same turn it created them, instead of discovering them
 * three edits later.
 */

import { existsSync, readFileSync } from "node:fs";
import {
	Throttle,
	detectLanguage,
	formatVerifyBlock,
	resolveCommand,
	shouldVerify,
	truncate,
	type Language,
} from "./core.ts";

/** Marker file that identifies a project root for each language. */
const MARKERS: Record<Language, string> = {
	go: "go.mod",
	rust: "Cargo.toml",
	ts: "tsconfig.json",
};

const DEFAULT_MAX_OUTPUT_CHARS = 1200;
const DEFAULT_TIMEOUT_MS = 120_000;
const THROTTLE_MS = 10_000;
const MAX_ROOT_WALK = 8;

export interface ExecResultLike {
	stdout: string;
	stderr: string;
	code: number;
}

/** The small part of ExtensionAPI this extension needs; injected for tests. */
export interface HandlerDeps {
	exec(
		command: string,
		args: string[],
		options: { cwd: string; timeout: number },
	): Promise<ExecResultLike>;
	exists(path: string): boolean;
	readJson(path: string): Record<string, unknown> | null;
	now(): number;
	timeoutMs?: number;
	maxOutputChars?: number;
	throttleMs?: number;
}

interface ToolResultLike {
	toolName?: string;
	input?: Record<string, unknown>;
	content?: { type: string; text?: string }[];
	isError?: boolean;
}

interface ContextLike {
	cwd?: string;
}

interface ToolResultPatch {
	content: { type: "text"; text: string }[];
}

function dirnameOf(path: string): string {
	const index = path.lastIndexOf("/");
	if (index <= 0) return "/";
	return path.slice(0, index);
}

function joinPath(dir: string, name: string): string {
	return dir.endsWith("/") ? dir + name : `${dir}/${name}`;
}

function resolvePath(path: string, cwd: string): string {
	return path.startsWith("/") ? path : joinPath(cwd, path);
}

/** Nearest ancestor directory holding the language's marker file. */
function findProjectRoot(
	filePath: string,
	lang: Language,
	exists: (path: string) => boolean,
): string | null {
	let dir = dirnameOf(filePath);
	for (let depth = 0; depth < MAX_ROOT_WALK; depth++) {
		if (exists(joinPath(dir, MARKERS[lang]))) return dir;
		const parent = dirnameOf(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return null;
}

function outputOf(result: ExecResultLike): string {
	const parts = [result.stderr, result.stdout].filter((part) => part && part.trim());
	return parts.join("\n").trim();
}

/**
 * Build the tool_result handler. Everything it touches comes from `deps`, so
 * the whole behaviour is testable without a pi session.
 */
export function createToolResultHandler(deps: HandlerDeps) {
	const throttle = new Throttle(deps.throttleMs ?? THROTTLE_MS);

	return async (
		event: ToolResultLike,
		ctx: ContextLike,
	): Promise<ToolResultPatch | undefined> => {
		if (event.isError) return undefined;
		const toolName = event.toolName ?? "";
		const input = event.input ?? {};
		if (!shouldVerify(toolName, input)) return undefined;

		const cwd = ctx.cwd ?? process.cwd();
		const filePath = resolvePath(String(input.path), cwd);
		const lang = detectLanguage(filePath);
		if (!lang) return undefined;

		const root = findProjectRoot(filePath, lang, deps.exists);
		if (!root) return undefined;

		const config =
			deps.readJson(joinPath(root, ".pi/verify.json")) ??
			deps.readJson(joinPath(cwd, ".pi/verify.json")) ??
			{};
		if (config.disabled === true) return undefined;

		const content = String(input.content ?? input.newText ?? filePath);
		if (!throttle.allows(filePath, content, deps.now())) return undefined;

		const override = typeof config.command === "string" ? config.command : undefined;
		const args = resolveCommand(lang, {
			hasMiseConfig: deps.exists(joinPath(root, "mise.toml")),
			cwd: root,
			override,
		});
		const commandLabel = args.join(" ");

		let result: ExecResultLike;
		try {
			result = await deps.exec(args[0], args.slice(1), {
				cwd: root,
				timeout: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
			});
		} catch {
			// No toolchain on this host: say nothing rather than blame the edit.
			return undefined;
		}

		const maxChars =
			typeof config.maxOutputChars === "number"
				? config.maxOutputChars
				: (deps.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS);
		const block = formatVerifyBlock({
			ok: result.code === 0,
			command: commandLabel,
			output: truncate(outputOf(result), maxChars),
		});

		const previous = (event.content ?? []) as { type: "text"; text: string }[];
		return { content: [...previous, { type: "text", text: block }] };
	};
}

/** Real dependencies, backed by the pi runtime. */
function runtimeDeps(pi: any): HandlerDeps {
	return {
		exec: (command, args, options) => pi.exec(command, args, options),
		exists: (path: string) => existsSync(path),
		readJson: (path: string) => {
			try {
				return JSON.parse(readFileSync(path, "utf8"));
			} catch {
				return null;
			}
		},
		now: () => Date.now(),
	};
}

export default function (pi: any) {
	const handler = createToolResultHandler(runtimeDeps(pi));
	pi.on("tool_result", handler);

	pi.registerCommand("verify-on-write", {
		description: "Show or toggle the post-write build check",
		handler: async (_args: string, ctx: any) => {
			ctx.ui?.notify?.(
				"verify-on-write is active: writes to .go/.rs/.ts run the project check and append the output",
				"info",
			);
		},
	});
}
