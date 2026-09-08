/** First name plus the next name's initial, restricted to handle characters. */
export function usernameFromName(name: string) {
	const [first = "", next = ""] = name
		.trim()
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.split(/\s+/)
		.map((part) => part.replace(/[^a-z0-9]/g, ""));
	return `${first.slice(0, 31)}${next.slice(0, 1)}`;
}

/** Add two random digits; the server still checks availability when saving. */
export function generateUsername(name: string, previous = "") {
	const stem = usernameFromName(name).slice(0, 30);
	if (!stem) return "";
	const suffix = 10 + (crypto.getRandomValues(new Uint32Array(1))[0] % 90);
	const suggestion = `${stem}${suffix}`;
	return suggestion === previous ? `${stem}${suffix === 99 ? 10 : suffix + 1}` : suggestion;
}
