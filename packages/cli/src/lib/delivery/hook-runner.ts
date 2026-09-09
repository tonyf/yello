import { MAX_HOOK_INPUT_BYTES, OUTPUT_RESERVE_MS } from "./constants";
import { NativeHarness, NativeHookInput } from "./schemas";

/** The entry-point watchdog also covers imports and argument failures before this runner loads. */
export async function runHook(harness: string, deadline: number): Promise<unknown> {
	let database: import("./database").DeliveryDatabase | undefined;
	try {
		const parsedHarness = NativeHarness.parse(harness);
		const text = await new Promise<string>((resolve, reject) => {
			const chunks: Buffer[] = [];
			let bytes = 0;
			const timer = setTimeout(
				() => finish(new Error("Hook input timed out.")),
				Math.max(0, deadline - OUTPUT_RESERVE_MS - performance.now()),
			);
			const finish = (error?: Error) => {
				clearTimeout(timer);
				process.stdin.removeListener("data", data);
				process.stdin.removeListener("end", end);
				process.stdin.removeListener("error", fail);
				process.stdin.pause();
				if (error) reject(error);
				else resolve(Buffer.concat(chunks).toString("utf8"));
			};
			const data = (chunk: Buffer) => {
				bytes += chunk.byteLength;
				if (bytes > MAX_HOOK_INPUT_BYTES) finish(new Error("Hook input exceeds the limit."));
				else chunks.push(chunk);
			};
			const end = () => finish();
			const fail = (error: Error) => finish(error);
			process.stdin.on("data", data);
			process.stdin.once("end", end);
			process.stdin.once("error", fail);
		});
		const input = NativeHookInput.parse(JSON.parse(text));
		const { DeliveryDatabase } = await import("./database");
		const { Journal } = await import("./journal");
		const { turnBoundary } = await import("./turn-boundary");
		database = DeliveryDatabase.open({ mode: "write" });
		return await turnBoundary(new Journal(database), parsedHarness, input, deadline);
	} catch {
		return {};
	} finally {
		database?.close();
	}
}
