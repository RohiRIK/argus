/**
 * Print the one-time code the sign-in page asks for when creating the first admin account.
 * Usage: bun run auth:setup-code   (inside Docker: docker exec argus bun run auth:setup-code)
 *
 * The code is derived from ARGUS_MASTER_KEY and only works while no account exists.
 */
import { deriveSetupCode } from "../src/lib/auth/access";

const master = process.env.ARGUS_MASTER_KEY;
if (!master || !/^[0-9a-fA-F]{64}$/u.test(master)) {
  console.error("ARGUS_MASTER_KEY is not set (64 hex characters). Load your .env first.");
  process.exit(1);
}
console.log(await deriveSetupCode(master));
