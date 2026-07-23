import * as v from "valibot";

export const BillingSummaryResponse = v.looseObject({
	scope: v.record(v.string(), v.unknown()),
});
