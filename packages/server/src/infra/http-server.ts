type RequestTimeoutServer = {
	timeout(request: Request, seconds: number): unknown;
};

/** Disable Bun's per-request idle timeout for long-lived SSE responses. */
export function configureStreamingRequestTimeout(request: Request, server: RequestTimeoutServer) {
	const acceptsEventStream = (request.headers.get("accept") ?? "")
		.split(",")
		.some((value) => value.split(";", 1)[0]?.trim().toLowerCase() === "text/event-stream");
	if (!acceptsEventStream) return false;

	server.timeout(request, 0);
	return true;
}
