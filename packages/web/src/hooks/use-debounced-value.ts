import { useEffect, useState } from "react";

/** A trimmed search term that settles 300 ms after typing stops; clearing applies at once. */
export function useDebouncedValue(value: string) {
	const [debounced, setDebounced] = useState(value);

	useEffect(() => {
		const timeout = window.setTimeout(() => setDebounced(value.trim()), 300);

		return () => window.clearTimeout(timeout);
	}, [value]);

	return value ? debounced : "";
}
