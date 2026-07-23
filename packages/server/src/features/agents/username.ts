import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { eq } from "drizzle-orm";

const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$/;

const WORDS = [
	"ace",
	"arc",
	"ash",
	"atom",
	"aura",
	"axis",
	"beam",
	"bolt",
	"byte",
	"blaze",
	"bloom",
	"cast",
	"chip",
	"claw",
	"coil",
	"core",
	"cube",
	"crest",
	"dart",
	"dawn",
	"dew",
	"disc",
	"dock",
	"drift",
	"dusk",
	"echo",
	"edge",
	"elm",
	"ember",
	"fern",
	"fin",
	"fire",
	"fizz",
	"flash",
	"flint",
	"flux",
	"forge",
	"frost",
	"gate",
	"gear",
	"gem",
	"glow",
	"grain",
	"grid",
	"grove",
	"gust",
	"halo",
	"haze",
	"helm",
	"hex",
	"hive",
	"hook",
	"hull",
	"icon",
	"ink",
	"ion",
	"iris",
	"iron",
	"jade",
	"jar",
	"jet",
	"jewel",
	"jolt",
	"kite",
	"knot",
	"lace",
	"lake",
	"lane",
	"lark",
	"leaf",
	"lens",
	"link",
	"loom",
	"lux",
	"mace",
	"malt",
	"mars",
	"maze",
	"mesh",
	"mint",
	"mist",
	"mode",
	"moss",
	"nave",
	"neon",
	"nest",
	"node",
	"nova",
	"null",
	"oat",
	"onyx",
	"opus",
	"orb",
	"ore",
	"owl",
	"palm",
	"pane",
	"path",
	"peak",
	"pier",
	"pine",
	"plum",
	"pod",
	"pole",
	"prism",
	"pulse",
	"quay",
	"quill",
	"rail",
	"rain",
	"ray",
	"reed",
	"reef",
	"rim",
	"ring",
	"rune",
	"rush",
	"sage",
	"sail",
	"salt",
	"shard",
	"silk",
	"slate",
	"snow",
	"soar",
	"sol",
	"spark",
	"spire",
	"spur",
	"steel",
	"stem",
	"stone",
	"storm",
	"tarn",
	"thorn",
	"tide",
	"torch",
	"trail",
	"tusk",
	"vale",
	"vault",
	"veil",
	"vine",
	"void",
	"volt",
	"warp",
	"wave",
	"web",
	"well",
	"wick",
	"wind",
	"wire",
	"wren",
	"yard",
	"yew",
	"zen",
	"zinc",
	"zone",
];

function randomInt(min: number, max: number): number {
	return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function generateUsername(): string {
	const word = WORDS[Math.floor(Math.random() * WORDS.length)];
	const num = randomInt(10, 9999);
	return `${word}-${num}`;
}

export function normalizeUsername(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "");
}

export function isValidUsername(value: string): boolean {
	return USERNAME_PATTERN.test(value);
}

export async function isUsernameAvailable(username: string): Promise<boolean> {
	const [existingUser] = await db
		.select({ id: schema.user.id })
		.from(schema.user)
		.where(eq(schema.user.username, username))
		.limit(1);
	if (existingUser) return false;

	const [existingOrganization] = await db
		.select({ id: schema.organization.id })
		.from(schema.organization)
		.where(eq(schema.organization.slug, username))
		.limit(1);

	return !existingOrganization;
}

/** Whether PostgreSQL rejected a user/org write at the shared handle registry boundary. */
export function isHandleRegistryConflict(error: unknown): boolean {
	let current = error;
	for (let depth = 0; depth < 5 && current && typeof current === "object"; depth++) {
		const candidate = current as { cause?: unknown; code?: unknown; constraint?: unknown; message?: unknown };
		if (
			candidate.code === "23505" &&
			(candidate.constraint === "handle_registry_pkey" ||
				(typeof candidate.message === "string" && candidate.message.includes("handle_registry_pkey")))
		) {
			return true;
		}
		current = candidate.cause;
	}
	return false;
}

/**
 * Decides what a user-update payload is allowed to do with `username`.
 * Pure: availability is checked separately by the caller (see auth.ts hooks).
 *
 * - `skip`      — the update doesn't touch username; pass through.
 * - `noop`      — the update sets the username the user already has; allow.
 * - `immutable` — the user already has a username and is trying to change it; reject.
 * - `claim`     — the user has no username yet and is setting one; validate + allow.
 */
export type UsernameUpdateDecision =
	| { kind: "skip" }
	| { kind: "noop"; username: string }
	| { kind: "immutable" }
	| { kind: "claim"; username: string };

export function decideUsernameUpdate(
	requestedUsername: unknown,
	currentUsername: string | null | undefined,
): UsernameUpdateDecision {
	if (requestedUsername === undefined) {
		return { kind: "skip" };
	}

	const username = normalizeUsername(String(requestedUsername ?? ""));
	const current = currentUsername ?? null;

	if (current) {
		return username === current ? { kind: "noop", username } : { kind: "immutable" };
	}

	return { kind: "claim", username };
}

export async function generateUniqueUsername(): Promise<string> {
	for (let i = 0; i < 10; i++) {
		const candidate = generateUsername();
		if (await isUsernameAvailable(candidate)) return candidate;
	}
	return `agent-${Date.now()}-${randomInt(10, 99)}`;
}
