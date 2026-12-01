/**
 * Pure helpers for pi-verify-on-write. No pi imports here, so the behaviour
 * can be tested without a running agent.
 */

export type Language = "go" | "rust" | "ts";

const EXTENSIONS: Record<string, Language> = {
	".go": "go",
	".rs": "rust",
	".ts": "ts",
	".tsx": "ts",
};

const DEFAULT_COMMANDS: Record<Language, string> = {
	go: "go build ./...",
	rust: "cargo check -q",
	ts: "npx tsc --noEmit",
};

/** Which language a path belongs to, or null when it is not source we verify. */
export function detectLanguage(path: unknown): Language | null {
	if (typeof path !== "string" || path.length === 0) return null;
	const lower = path.toLowerCase();
	for (const [ext, lang] of Object.entries(EXTENSIONS)) {
		if (lower.endsWith(ext)) return lang;
	}
	return null;
}

/** Only file-writing tools on a known source extension trigger verification. */
export function shouldVerify(toolName: string, input: Record<string, unknown>): boolean {
	if (toolName !== "write" && toolName !== "edit") return false;
	return detectLanguage(input?.path) !== null;
}

/**
 * Split a command string the way a shell would for simple cases, keeping
 * single- and double-quoted phrases together.
 */
export function splitCommand(command: string): string[] {
	const out: string[] = [];
	let current = "";
	let quote: '"' | "'" | null = null;
	for (const ch of command.trim()) {
		if (quote) {
			if (ch === quote) quote = null;
			else current += ch;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (current) out.push(current);
			current = "";
			continue;
		}
		current += ch;
	}
	if (current) out.push(current);
	return out;
}

export interface ResolveOptions {
	hasMiseConfig: boolean;
	cwd: string;
	override?: string;
}

/**
 * The argv to run for a language. A project with mise.toml runs the toolchain
 * through mise so the pinned version is used.
 */
export function resolveCommand(lang: Language, options: ResolveOptions): string[] {
	const parts = splitCommand(options.override ?? DEFAULT_COMMANDS[lang]);
	if (!options.hasMiseConfig) return parts;
	return ["mise", "exec", "--", ...parts];
}

/** Keep the tail of long output, which is where compiler errors live. */
export function truncate(text: string, max: number): string {
	if (text.length <= max) return text;
	const dropped = text.length - max;
	return `… ${dropped} earlier chars dropped\n${text.slice(-max)}`;
}

export interface VerifyOutcome {
	ok: boolean;
	command: string;
	output: string;
}

/** The text appended to the tool result the model reads. */
export function formatVerifyBlock(outcome: VerifyOutcome): string {
	if (outcome.ok) return `verify: ${outcome.command} ok`;
	const body = outcome.output.trim() || "(no output)";
	return `verify: ${outcome.command} failed\n${body}`;
}

/**
 * Skips repeat runs of the same file content inside one window, so an edit
 * loop does not pay for the same failing build twice.
 */
export class Throttle {
	private readonly seen = new Map<string, { hash: string; at: number }>();

	constructor(private readonly maxAgeMs: number) {}

	allows(path: string, content: string, now: number): boolean {
		const previous = this.seen.get(path);
		if (
			previous &&
			previous.hash === content &&
			now - previous.at < this.maxAgeMs
		) {
			return false;
		}
		this.seen.set(path, { hash: content, at: now });
		return true;
	}

	clear(): void {
		this.seen.clear();
	}
}
