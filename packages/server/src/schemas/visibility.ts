import { z } from "zod";

/** Account-owned resources share these visibility rules. */
export const Visibility = z.enum(["private", "organization", "public"]);
export type Visibility = z.infer<typeof Visibility>;
