/** Eight attention layers, each with radius 128: retain a 1024-token context halo. */
export function inferenceWindows(tokens: number) {
	const size = 4096;
	const halo = 1024;
	const windows: { start: number; end: number; keepStart: number; keepEnd: number }[] = [];

	for (let start = 0; start < tokens; start += size - 2 * halo) {
		const end = Math.min(start + size, tokens);
		windows.push({
			start,
			end,
			keepStart: start === 0 ? 0 : halo,
			keepEnd: end === tokens ? end - start : size - halo,
		});

		if (end === tokens) break;
	}

	return windows;
}
