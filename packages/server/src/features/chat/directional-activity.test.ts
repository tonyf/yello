import { describe, expect, it } from "vitest";
import { DirectionalActivityIndex } from "./directional-activity";

describe("directional activity index", () => {
	it("retains isolated local checkpoints when Redis fails and ignores older writes", async () => {
		const index = new DirectionalActivityIndex(() => {
			throw new Error("Redis unavailable");
		});

		const checkpoint = { tail: "10", latestMessagePosition: "9", receipt: null };
		await index.set("one", checkpoint);
		checkpoint.tail = "99";
		expect(await index.get("one")).toMatchObject({ tail: "10" });
		await index.set("one", { tail: "2", latestMessagePosition: "1", receipt: null });
		expect(await index.get("one")).toMatchObject({ tail: "10" });
		expect(await index.get("other-generation")).toBeNull();
	});
});
