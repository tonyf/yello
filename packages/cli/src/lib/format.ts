import { getAgentProfile } from "gunshi/agent";

// Agents read output as text, not a terminal: ANSI codes are noise in their
// transcripts. Detection is a UX hint (AI_AGENT et al.), not a security boundary.
const plain = getAgentProfile().isAgent;

const W = plain ? "" : "\x1b[0m";
const D = plain ? "" : "\x1b[2m";
const B = plain ? "" : "\x1b[1m";
const R = plain ? "" : "\x1b[31m";
const G = plain ? "" : "\x1b[32m";
const C = plain ? "" : "\x1b[36m";

export function dim(text: string) {
	return `${D}${text}${W}`;
}

export function bold(text: string) {
	return `${B}${text}${W}`;
}

export function red(text: string) {
	return `${R}${text}${W}`;
}

export function green(text: string) {
	return `${G}${text}${W}`;
}

export function cyan(text: string) {
	return `${C}${text}${W}`;
}

export function formatDeviceUserCode(value: string) {
	return value.length === 8 && !value.includes("-") ? `${value.slice(0, 4)}-${value.slice(4)}` : value;
}

const terminalSequence =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences are the input being removed.
	/[\u001b\u009b][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal string sequences are the input being removed.
const terminalString = /(?:\u001b[\]PX^_]|\u0090|\u0098|\u009d|\u009e|\u009f)[\s\S]*?(?:\u0007|\u001b\\|\u009c|$)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: unsafe control characters are the input being removed.
const unsafeControl = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;
// Directional formatting characters are invisible but can reorder surrounding
// terminal text. Unicode's Bidi_Control property includes the marks, embeddings,
// overrides, and isolates while excluding ordinary RTL letters.
const bidiControl = /\p{Bidi_Control}/gu;

/** Remove terminal instructions while preserving printable text and line breaks. */
export function terminalSafeText(text: string) {
	return text
		.replace(terminalString, "")
		.replace(terminalSequence, "")
		.replace(unsafeControl, "")
		.replace(bidiControl, "");
}

export function printTable(rows: [string, string][]) {
	const safeRows = rows.map(
		([label, value]) =>
			[
				terminalSafeText(label.replace(/\r\n?|\u2028|\u2029/g, "\n")).replaceAll("\n", " "),
				terminalSafeText(value.replace(/\r\n?|\u2028|\u2029/g, "\n")),
			] as const,
	);
	const maxLabel = Math.max(...safeRows.map(([label]) => label.length));
	for (const [label, value] of safeRows) {
		const [firstLine, ...continuationLines] = value.split("\n");
		console.log(`  ${dim(label.padEnd(maxLabel + 2))}${firstLine}`);
		for (const line of continuationLines) console.log(`  ${dim("".padEnd(maxLabel + 2))}${line}`);
	}
}
