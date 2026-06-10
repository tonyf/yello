import { bold, red } from "../../lib/format.js";

export function formatDate(value: string | null) {
	return value ? new Date(value).toLocaleDateString() : "";
}

export function formatDateTime(value: string | null) {
	return value ? new Date(value).toLocaleString() : "";
}

export function truncate(value: string, maxLength: number) {
	return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

export function printSigningSecret(secret: string) {
	console.log(`\n  ${bold("Signing secret:")} ${secret}`);
	console.log(`  ${bold(red("Save this secret now — it will not be shown again."))}`);
}
