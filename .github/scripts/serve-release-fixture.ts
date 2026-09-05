import { resolve, sep } from "node:path";

const root = resolve(process.argv[2]);
Bun.serve({
	hostname: process.argv[3] ?? "127.0.0.1",
	port: 48731,
	async fetch(request) {
		const path = resolve(root, `.${new URL(request.url).pathname}`);
		if (!path.startsWith(`${root}${sep}`)) return new Response(null, { status: 404 });
		const file = Bun.file(path);
		return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 });
	},
});
