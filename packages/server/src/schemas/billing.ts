import * as v from "valibot";

/** Billing scope selector: absent or "personal" for the personal account, otherwise an organization id. */
export const BillingSummaryQuery = v.object({
	scope: v.optional(v.string()),
});

export const BillingSummaryResponse = v.looseObject({
	scope: v.record(v.string(), v.unknown()),
});
