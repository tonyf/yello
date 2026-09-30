import { setTimeout as nextTimerTurn } from "node:timers/promises";
import type { TestingLibraryMatchers } from "@testing-library/jest-dom/matchers";
import * as matchers from "@testing-library/jest-dom/matchers";
import { cleanup } from "@testing-library/react";
import { afterEach, expect, vi } from "vitest";

// Register with this workspace’s Vitest; other packages can use older versions.
expect.extend(matchers);

declare module "vitest" {
	interface Assertion<T> extends TestingLibraryMatchers<unknown, T> {}

	interface AsymmetricMatchersContaining extends TestingLibraryMatchers<unknown, unknown> {}
}

afterEach(async () => {
	cleanup();

	// Radix defers focus-scope teardown with a zero-delay timer. Finish it while
	// this jsdom's event constructors still match its detached portal elements.
	if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
	await nextTimerTurn(0);
});

// jsdom is missing a few APIs that Radix UI primitives rely on.
if (!globalThis.ResizeObserver) {
	globalThis.ResizeObserver = class ResizeObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}

if (!globalThis.IntersectionObserver) {
	globalThis.IntersectionObserver = class IntersectionObserver {
		readonly root = null;
		readonly rootMargin = "0px";
		readonly thresholds = [0];
		observe() {}
		unobserve() {}
		disconnect() {}
		takeRecords() {
			return [];
		}
	};
}

if (!Element.prototype.hasPointerCapture) {
	Element.prototype.hasPointerCapture = () => false;
}

if (!Element.prototype.setPointerCapture) {
	Element.prototype.setPointerCapture = () => {};
}

if (!Element.prototype.releasePointerCapture) {
	Element.prototype.releasePointerCapture = () => {};
}

if (!Element.prototype.scrollIntoView) {
	Element.prototype.scrollIntoView = () => {};
}

if (!window.matchMedia) {
	window.matchMedia = (query: string) => ({
		matches: false,
		media: query,
		onchange: null,
		addListener: vi.fn(),
		removeListener: vi.fn(),
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		dispatchEvent: vi.fn(() => true),
	});
}
