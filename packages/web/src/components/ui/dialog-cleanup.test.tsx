import { render } from "@testing-library/react";
import { afterAll, expect, test, vi } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog";

const restoreFocus = vi.fn();

test.each([false, true])("finishes dialog cleanup before disposing the DOM (fake timers: %s)", (fakeTimers) => {
	if (fakeTimers) vi.useFakeTimers();
	render(
		<Dialog open>
			<DialogContent onCloseAutoFocus={restoreFocus}>
				<DialogTitle>Cleanup regression</DialogTitle>
				<DialogDescription>Leave the focus scope mounted until test cleanup.</DialogDescription>
			</DialogContent>
		</Dialog>,
	);
});

afterAll(() => {
	vi.useRealTimers();
	// Deferred focus restoration must finish before this file's DOM environment is disposed.
	expect(restoreFocus).toHaveBeenCalledTimes(2);
});
