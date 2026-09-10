import { CliError } from "@/lib/json-output";
export class DeliveryFailure extends CliError {
	constructor(
		message: string,
		code: string,
		readonly disposition: "retry" | "stop" | "uncertain",
	) {
		super(message, code);
	}
}
