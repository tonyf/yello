import { expect, test } from "vitest";
import { publicSiteUrl } from "./public-site-url";

test("standalone app development links leave the app instead of reloading it", () => {
	expect(publicSiteUrl("/")).toBe("https://yello.sh/");
	expect(publicSiteUrl("/legal/terms")).toBe("https://yello.sh/legal/terms");
});
