import type { TestingLibraryMatchers } from "@testing-library/jest-dom/matchers";
import * as matchers from "@testing-library/jest-dom/matchers";
import { cleanup } from "@testing-library/react";
import { afterEach, expect } from "vitest";

expect.extend(matchers);

declare module "vitest" {
	interface Assertion<T> extends TestingLibraryMatchers<unknown, T> {}

	interface AsymmetricMatchersContaining extends TestingLibraryMatchers<unknown, unknown> {}
}

afterEach(() => {
	cleanup();
});
