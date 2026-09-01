const W = "\x1b[0m";
const Y = "\x1b[1;33m";
const D = "\x1b[2m";
const B = "\x1b[1m";
const R = "\x1b[31m";
const G = "\x1b[32m";
const C = "\x1b[36m";

export function brand(text: string) {
	return `${Y}${text}${W}`;
}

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
