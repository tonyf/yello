/** The Portless postgres app runs PGlite; other PostgreSQL endpoints retain a concurrent pool. */
export function databasePoolOptions(url: string, pglite = process.env.YELLO_PGLITE === "1") {
	const host = new URL(url).hostname;
	return pglite || /(^|\.)postgres\.yello(?:\.[a-z0-9-]+)*\.localhost$/.test(host) ? { max: 1 } : {};
}
