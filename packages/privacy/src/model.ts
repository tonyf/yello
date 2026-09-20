import type { PiiCategory } from "./policy";

export const MODEL_LABEL_CATEGORIES = {
	private_email: "email",
	private_phone: "phone",
	private_person: "person",
	private_address: "address",
	private_date: "date",
	private_url: "url",
	account_number: "account_number",
	secret: "secret",
} as const satisfies Record<string, PiiCategory>;

export const MODEL_LABELS = [
	"private_email",
	"private_phone",
	"private_person",
	"private_address",
	"private_date",
	"private_url",
	"account_number",
	"secret",
] as const satisfies readonly (keyof typeof MODEL_LABEL_CATEGORIES)[];
