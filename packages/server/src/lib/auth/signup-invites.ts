import { createHash, randomBytes } from "node:crypto";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { getWebUrl } from "@server/lib/platform/portless";
import { and, eq, gt, isNull, lt, or } from "drizzle-orm";

const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const RESERVATION_TTL_MS = 10 * 60 * 1000;

export function isSignupInviteRequired(value = process.env.SIGNUP_INVITE_REQUIRED) {
	if (!value) {
		return true;
	}

	return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

export type SignupInviteReservation = {
	inviteId: string;
	reservationId: string;
	accepted?: boolean;
};

export function normalizeInviteEmail(email: string) {
	return email.trim().toLowerCase();
}

export function createSignupInviteToken() {
	return randomBytes(32).toString("base64url");
}

export function hashSignupInviteToken(token: string) {
	return createHash("sha256").update(token).digest("hex");
}

export function getSignupInviteExpiresAt(now = new Date()) {
	return new Date(now.getTime() + INVITE_TTL_MS);
}

export async function createSignupInvite(input: { email: string; invitedByUserId: string }) {
	const token = createSignupInviteToken();
	const now = new Date();
	const invite = {
		id: crypto.randomUUID(),
		email: normalizeInviteEmail(input.email),
		tokenHash: hashSignupInviteToken(token),
		invitedByUserId: input.invitedByUserId,
		status: "pending",
		expiresAt: getSignupInviteExpiresAt(now),
		createdAt: now,
		updatedAt: now,
	};

	await db.insert(schema.accountSignupInvite).values(invite);

	return {
		...invite,
		token,
	};
}

export async function getUsableSignupInviteByToken(token: string) {
	const tokenHash = hashSignupInviteToken(token);
	const now = new Date();
	const [invite] = await db
		.select({
			id: schema.accountSignupInvite.id,
			email: schema.accountSignupInvite.email,
			expiresAt: schema.accountSignupInvite.expiresAt,
			status: schema.accountSignupInvite.status,
		})
		.from(schema.accountSignupInvite)
		.where(
			and(
				eq(schema.accountSignupInvite.tokenHash, tokenHash),
				eq(schema.accountSignupInvite.status, "pending"),
				gt(schema.accountSignupInvite.expiresAt, now),
			),
		)
		.limit(1);

	return invite ?? null;
}

export async function reserveSignupInviteForEmail(input: { token: string; email: string }) {
	const tokenHash = hashSignupInviteToken(input.token);
	const email = normalizeInviteEmail(input.email);
	const now = new Date();
	const staleReservationBefore = new Date(now.getTime() - RESERVATION_TTL_MS);
	const reservationId = crypto.randomUUID();

	const [invite] = await db
		.update(schema.accountSignupInvite)
		.set({
			reservedBy: reservationId,
			reservedAt: now,
			updatedAt: now,
		})
		.where(
			and(
				eq(schema.accountSignupInvite.tokenHash, tokenHash),
				eq(schema.accountSignupInvite.email, email),
				eq(schema.accountSignupInvite.status, "pending"),
				gt(schema.accountSignupInvite.expiresAt, now),
				or(
					isNull(schema.accountSignupInvite.reservedAt),
					lt(schema.accountSignupInvite.reservedAt, staleReservationBefore),
				),
			),
		)
		.returning({
			id: schema.accountSignupInvite.id,
		});

	if (!invite) {
		return null;
	}

	return {
		inviteId: invite.id,
		reservationId,
	} satisfies SignupInviteReservation;
}

export async function acceptReservedSignupInvite(input: {
	reservation: SignupInviteReservation;
	acceptedByUserId: string;
}) {
	const now = new Date();
	const [invite] = await db
		.update(schema.accountSignupInvite)
		.set({
			status: "accepted",
			acceptedByUserId: input.acceptedByUserId,
			acceptedAt: now,
			reservedBy: null,
			reservedAt: null,
			updatedAt: now,
		})
		.where(
			and(
				eq(schema.accountSignupInvite.id, input.reservation.inviteId),
				eq(schema.accountSignupInvite.status, "pending"),
				eq(schema.accountSignupInvite.reservedBy, input.reservation.reservationId),
			),
		)
		.returning({ id: schema.accountSignupInvite.id });

	if (!invite) {
		return false;
	}

	input.reservation.accepted = true;
	return true;
}

export async function releaseSignupInviteReservation(reservation: SignupInviteReservation) {
	if (reservation.accepted) {
		return;
	}

	await db
		.update(schema.accountSignupInvite)
		.set({
			reservedBy: null,
			reservedAt: null,
			updatedAt: new Date(),
		})
		.where(
			and(
				eq(schema.accountSignupInvite.id, reservation.inviteId),
				eq(schema.accountSignupInvite.status, "pending"),
				eq(schema.accountSignupInvite.reservedBy, reservation.reservationId),
			),
		);
}

export function signupUrl(token: string) {
	const webUrl = getWebUrl();
	const url = new URL("/sign-up", webUrl);
	url.searchParams.set("invite", token);
	return url.toString();
}
