export function allocateLoopbackPort(): number {
	const listener = Bun.listen({
		hostname: "127.0.0.1",
		port: 0,
		socket: {
			data() {},
		},
	});

	try {
		return listener.port;
	} finally {
		listener.stop(true);
	}
}
