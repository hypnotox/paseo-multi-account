// @ts-nocheck
// Copied from Paseo 0.20.3 (Apache-2.0, see server/vendor/LICENSE) by scripts/vendor-paseo-usage.sh,
// which added these three lines. Do not edit; rerun the script.
import { z } from "zod";

export const routeSchema = z.discriminatedUnion("store", [
  z.object({ store: z.enum(["claude", "pi"]), path: z.string().min(1) }).strict(),
  z
    .object({
      store: z.literal("keychain"),
      service: z.string().optional(),
      account: z.string().optional(),
    })
    .strict(),
]);
export const inputSchema = z
  .object({ route: routeSchema, accountKey: z.string().min(1).optional() })
  .strict();
export type UsageInput = z.infer<typeof inputSchema>;
