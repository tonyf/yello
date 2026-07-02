import * as v from "valibot";

function isPrivateIpv4(hostname: string) {
	const parts = hostname.split(".").map((part) => Number(part));
	if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
		return false;
	}
	const [a, b] = parts;
	return (
		a === 10 ||
		a === 127 ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		a === 0
	);
}

function isPrivateWebhookUrl(value: string) {
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" && url.protocol !== "http:") return true;
		const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
		return (
			hostname === "localhost" ||
			hostname.endsWith(".localhost") ||
			hostname.endsWith(".internal") ||
			hostname.endsWith(".local") ||
			hostname === "::1" ||
			hostname === "::0" ||
			hostname === "" ||
			(hostname.includes(":") &&
				(hostname.startsWith("fc") ||
					hostname.startsWith("fd") ||
					hostname.startsWith("fe80") ||
					hostname === "::")) ||
			isPrivateIpv4(hostname)
		);
	} catch {
		return true;
	}
}

const WebhookUrl = v.pipe(
	v.string(),
	v.nonEmpty("url is required"),
	v.url("url must be a valid URL"),
	v.check((url) => {
		try {
			return new URL(url).protocol === "https:" || new URL(url).protocol === "http:";
		} catch {
			return false;
		}
	}, "url must use https or http"),
	v.check((url) => !isPrivateWebhookUrl(url), "url must not target loopback, private, link-local, or metadata hosts"),
);

export const ListWebhookEndpointsQuery = v.object({
	memberId: v.optional(v.string()),
	organizationId: v.optional(v.string()),
});

export const CreateWebhookEndpointBody = v.object({
	memberId: v.pipe(v.string(), v.nonEmpty("memberId is required")),
	url: WebhookUrl,
	deliveryMode: v.optional(v.picklist(["webhook"])),
});

export const UpdateWebhookEndpointBody = v.object({
	url: v.optional(WebhookUrl),
	deliveryMode: v.optional(v.picklist(["webhook"])),
});

export const WebhookEndpointParam = v.object({
	endpointId: v.pipe(v.string(), v.nonEmpty("endpointId is required")),
});

export const WebhookDeliveryAttemptParam = v.object({
	endpointId: v.pipe(v.string(), v.nonEmpty("endpointId is required")),
	attemptId: v.pipe(v.string(), v.nonEmpty("attemptId is required")),
});
