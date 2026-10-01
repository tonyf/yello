import { readFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";

/** Real HTTPS with only this fixture's ephemeral CA; redirects are returned for explicit inspection. */
export function createHostedHttpsClient(origin: string, certificatePath: string) {
	const ca = readFileSync(certificatePath);

	return (path: string, init: { method?: string; headers?: HeadersInit; body?: string } = {}) =>
		new Promise<Response>((resolve, reject) => {
			const request = httpsRequest(
				new URL(path, origin),
				{
					ca,
					rejectUnauthorized: true,
					method: init.method ?? "GET",
					headers: Object.fromEntries(new Headers(init.headers)),
				},
				(incoming) => {
					const chunks: Buffer[] = [];
					incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
					incoming.once("error", reject);
					incoming.once("end", () => {
						const headers = new Headers();

						for (const [name, value] of Object.entries(incoming.headers))
							if (value) for (const entry of [value].flat()) headers.append(name, entry);
						resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode, headers }));
					});
				},
			);

			request.once("error", reject);
			request.setTimeout(60_000, () => request.destroy(new Error("Hosted fixture HTTPS timeout")));
			request.end(init.body);
		});
}
