/** Gate real S2 requests for selected chats without changing CLI or server admission. */
export class StorageGate {
	private readonly gates = new Map<string, { promise: Promise<void>; resolve(): void; entered: number }>();
	private readonly server;
	readonly origin: string;
	constructor(upstream: string) {
		this.server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			idleTimeout: 0,
			fetch: async (request) => {
				const url = new URL(request.url);
				const path = decodeURIComponent(url.pathname);

				for (const [chatId, gate] of this.gates) {
					if (!path.includes(`chats/${chatId}/`)) continue;
					gate.entered++;
					await gate.promise;
				}

				return fetch(new URL(`${url.pathname}${url.search}`, upstream), {
					// Forward compressed bytes with their original content-encoding.
					decompress: false,
					method: request.method,
					headers: request.headers,
					body: request.body,
					signal: request.signal,
				});
			},
		});
		this.origin = this.server.url.origin;
	}
	block(chatIds: string[]) {
		const entries = chatIds.map((id) => {
			if (this.gates.has(id)) throw new Error("Chat storage is already gated");
			const gate = { ...Promise.withResolvers<void>(), entered: 0 };
			this.gates.set(id, gate);

			return { id, gate };
		});

		return {
			entered: () => entries.map(({ gate }) => gate.entered),
			release: () => {
				for (const { id, gate } of entries) {
					this.gates.delete(id);
					gate.resolve();
				}
			},
		};
	}
	close() {
		for (const gate of this.gates.values()) gate.resolve();
		this.gates.clear();
		this.server.stop(true);
	}
}
