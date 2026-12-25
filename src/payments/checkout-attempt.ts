import { createHash } from "node:crypto";

// Match late events without copying raw provider identifiers into the audit log.
export const RETIRED_CHECKOUT = "payment.checkout_retired";

export function checkoutReference(accountId: string, resourceId: string) {
  return createHash("sha256")
    .update(JSON.stringify([accountId, resourceId]))
    .digest("hex");
}
