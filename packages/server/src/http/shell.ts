// Which frontend shell owns a path. Pure (no Bun-only imports) so vitest can
// pin the marketing/app split; web.ts registers these same paths with Hono
// (strict: false, so trailing slashes behave the same there).
export const MARKETING_SHELL_PATHS = ["/", "/legal/terms", "/legal/privacy"] as const;

const MARKETING_SHELL_SET: ReadonlySet<string> = new Set(MARKETING_SHELL_PATHS);

export function shellForPath(path: string): "marketing" | "app" {
	const normalized = path.length > 1 ? path.replace(/\/+$/, "") : path;

	return MARKETING_SHELL_SET.has(normalized) ? "marketing" : "app";
}
