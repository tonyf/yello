/** Opt-in structured measurements; no content, operation keys, credentials, or resource IDs. */
export function streamMetric(name: string, value: number | string) {
	if (process.env.YELLO_STREAM_METRICS !== "1") return;
	console.info(JSON.stringify({ type: "yello.stream.metric", name, value }));
}
