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

// Name protocol delimiters so the patterns describe terminal sequences without literal controls.
const [esc, bell, csi, dcs, sos, osc, pm, apc, st] = "\x1b\x07\x9b\x90\x98\x9d\x9e\x9f\x9c";
const terminalSequence = new RegExp(
	String.raw`[${esc}${csi}][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?${bell})|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))`,
	"g",
);
const terminalString = new RegExp(
	String.raw`(?:${esc}[\]PX^_]|[${dcs}${sos}${osc}${pm}${apc}])[\s\S]*?(?:${bell}|${esc}\\|${st}|$)`,
	"g",
);
const unsafeControl = /[^\P{Cc}\n]/gu;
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
