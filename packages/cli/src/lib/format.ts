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

export function printTable(rows: [string, string][]) {
	const maxLabel = Math.max(...rows.map(([label]) => label.length));
	for (const [label, value] of rows) {
		console.log(`  ${dim(label.padEnd(maxLabel + 2))}${value}`);
	}
}
