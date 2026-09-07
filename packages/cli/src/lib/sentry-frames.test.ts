import { expect, test } from "bun:test";
import { sentrySourceFilename } from "./sentry-frames";

test.each([
	["packages/cli/src/index.ts", "app:///packages/cli/src/index.ts"],
	["../../src/commands/login.ts", "app:///packages/cli/src/commands/login.ts"],
	["/home/runner/work/yello/yello/packages/cli/src/index.ts", "app:///packages/cli/src/index.ts"],
	["D:\\a\\yello\\yello\\packages\\cli\\src\\index.ts", "app:///packages/cli/src/index.ts"],
	["packages/server/src/schemas/agents.ts", "app:///packages/server/src/schemas/agents.ts"],
	["node:events", "node:events"],
	["/$bunfs/root/index.js", "/$bunfs/root/index.js"],
])("maps %s to its uploaded source artifact", (input, expected) => {
	expect(sentrySourceFilename(input)).toBe(expected);
});
