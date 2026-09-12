import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directoryDefaultQuestion } from "./agent-sharing";
import { readDirectorySharing, saveDirectorySharing } from "./directory-sharing";

const directories: string[] = [];

function directory() {
	const path = mkdtempSync(join(tmpdir(), "yello-sharing-"));
	directories.push(path);

	return realpathSync(path);
}

afterEach(() => {
	for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("only the exact directory config applies, and symlinked directories resolve consistently", () => {
	const parent = directory();
	const child = join(parent, "child");
	mkdirSync(child);
	saveDirectorySharing(parent, { visibility: "public", organizationId: null });
	expect(readDirectorySharing(child)).toEqual({ path: child, sharing: null });
	const alias = join(parent, "alias");
	symlinkSync(child, alias);
	saveDirectorySharing(alias, { visibility: "private", organizationId: null });
	expect(readDirectorySharing(child).sharing?.visibility).toBe("private");
	expect(readDirectorySharing(alias).path).toBe(child);
	expect(readDirectorySharing(parent).sharing?.visibility).toBe("public");
});

test("save preserves unrelated config and validates organization defaults", () => {
	const path = directory();
	mkdirSync(join(path, ".yello"));
	const file = join(path, ".yello", "config.json");
	writeFileSync(file, JSON.stringify({ editor: "vim", agent: { visibility: "private", future: true } }));
	const sharing = { visibility: "organization" as const, organizationId: crypto.randomUUID() };
	saveDirectorySharing(path, sharing);
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ editor: "vim", agent: { ...sharing, future: true } });
	expect(readDirectorySharing(path).sharing).toEqual(sharing);
	expect(() => saveDirectorySharing(path, { visibility: "organization", organizationId: null })).toThrow();
	expect(readDirectorySharing(path).sharing).toEqual(sharing);
});

test.each([
	"{",
	"[]",
	'{"agent":{"visibility":"organization"}}',
	'{"agent":{"visibility":"everyone"}}',
	"x".repeat(65537),
])("invalid config never silently widens sharing or gets overwritten (%#)", (text) => {
	const path = directory();
	mkdirSync(join(path, ".yello"));
	const file = join(path, ".yello", "config.json");
	writeFileSync(file, text);
	expect(() => readDirectorySharing(path)).toThrow();
	expect(() => saveDirectorySharing(path, { visibility: "public", organizationId: null })).toThrow();
	expect(readFileSync(file, "utf8")).toBe(text);
});

test("a config symlink cannot read or overwrite another folder's settings", () => {
	const path = directory();
	const outside = directory();
	saveDirectorySharing(outside, { visibility: "public", organizationId: null });
	mkdirSync(join(path, ".yello"));
	symlinkSync(join(outside, ".yello", "config.json"), join(path, ".yello", "config.json"));
	expect(() => readDirectorySharing(path)).toThrow();
	expect(() => saveDirectorySharing(path, { visibility: "private", organizationId: null })).toThrow();
	expect(readDirectorySharing(outside).sharing?.visibility).toBe("public");
});

test.each(["symlink", "file"])("a .yello %s cannot redirect directory settings", (kind) => {
	const path = directory();
	const outside = directory();
	saveDirectorySharing(outside, { visibility: "public", organizationId: null });

	if (kind === "symlink") symlinkSync(join(outside, ".yello"), join(path, ".yello"));
	else writeFileSync(join(path, ".yello"), "existing file");
	expect(() => readDirectorySharing(path)).toThrow();
	expect(() => saveDirectorySharing(path, { visibility: "private", organizationId: null })).toThrow();
	expect(readDirectorySharing(outside).sharing?.visibility).toBe("public");

	if (kind === "file") expect(readFileSync(join(path, ".yello"), "utf8")).toBe("existing file");
});

test("a default question never writes config; matching defaults need no question", () => {
	const path = directory();
	const sharing = { visibility: "public" as const, organizationId: null };
	const question = directoryDefaultQuestion(path, sharing, "https://example.test");
	expect(question?.options).toEqual(["Yes, save for this folder", "No, only this chat"]);
	expect(question?.saveCommand).toContain("agent defaults --directory");
	expect(existsSync(join(path, ".yello"))).toBe(false);
	saveDirectorySharing(path, sharing);
	expect(JSON.parse(readFileSync(join(path, ".yello", "config.json"), "utf8"))).toEqual({ agent: sharing });
	expect(directoryDefaultQuestion(path, sharing, "https://example.test")).toBeNull();
	expect(
		directoryDefaultQuestion(path, { visibility: "private", organizationId: null }, "https://example.test"),
	).not.toBeNull();
	expect(readDirectorySharing(path).sharing?.visibility).toBe("public");
});
