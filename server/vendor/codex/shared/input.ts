// @ts-nocheck
// Copied from Paseo 0.21.6 (Apache-2.0, see server/vendor/LICENSE) by scripts/vendor-paseo-usage.sh,
// which added these three lines. Do not edit; rerun the script.
import { z } from "zod";

export const routeSchema = z.discriminatedUnion("store", [
  z.object({ store: z.enum(["codex", "opencode", "pi"]), path: z.string().min(1) }).strict(),
  z
    .object({
      store: z.literal("opencode-db"),
      path: z.string().min(1),
      credentialId: z.string().min(1),
    })
    .strict(),
]);
export const inputSchema = z.object({ route: routeSchema }).strict();
export type CodexUsageInput = z.infer<typeof inputSchema>;
