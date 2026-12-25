import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const workers = Object.freeze({
  kwakworks: "ownchats-kwakworks",
  kwakwakwak: "ownchats-kwakwakwak",
  beardbandbykwak: "ownchats-beardband",
});
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const configName = (account) => `wrangler.${account}.json`;

/** Generate a local Wrangler config only; never create resources or deploy. */
export function configureInstance(root, account, databaseId) {
  if (!Object.hasOwn(workers, account)) {
    throw new Error(`Unknown account. Choose: ${Object.keys(workers).join(", ")}.`);
  }
  if (typeof databaseId !== "string" || !uuid.test(databaseId)) {
    throw new Error("Provide the UUID of this account's existing Cloudflare D1 database.");
  }
  const id = databaseId.toLowerCase();
  const worker = workers[account];
  // The upstream config is JSON with complete-line comments. Fail rather than
  // guessing if a future version uses another JSONC construct.
  const base = JSON.parse(readFileSync(join(root, "wrangler.jsonc"), "utf8").replace(/^\s*\/\/[^\n]*$/gm, ""));
  const binding = base.d1_databases?.find((item) => item.binding === "DB");
  if (!binding || base.d1_databases.length !== 1 || base.env) {
    throw new Error("Upstream database configuration changed; review before deploying.");
  }
  if (binding.database_id && binding.database_id.toLowerCase() === id) {
    throw new Error("Database is already configured in the root Worker.");
  }
  for (const other of Object.keys(workers)) {
    const path = join(root, configName(other));
    if (other === account || !existsSync(path)) continue;
    const previous = JSON.parse(readFileSync(path, "utf8"));
    if (previous.d1_databases?.some((database) => database.database_id?.toLowerCase() === id)) {
      throw new Error(`Database is already assigned to ${other}; each account needs its own D1 database.`);
    }
  }
  const configuration = {
    ...base,
    name: worker,
    // No root URLs, credentials, or account-specific vars may cross accounts.
    vars: { ACCESS_TEAM: "", ACCESS_AUD: "", PUBLIC_URL: "" },
    d1_databases: [{ ...binding, database_name: worker, database_id: id }],
  };
  const output = join(root, configName(account));
  const contents = JSON.stringify(configuration, null, 2) + "\n";
  if (existsSync(output)) {
    if (readFileSync(output, "utf8") !== contents) {
      throw new Error(`${configName(account)} already differs; review it manually rather than overwriting a deployment binding.`);
    }
  } else {
    writeFileSync(output, contents, { flag: "wx", mode: 0o600 });
  }
  return output;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error("Usage: npm run instance:config -- <account> <database-uuid>");
    console.log(`Prepared ${configureInstance(process.cwd(), process.argv[2], process.argv[3])}. No resources deployed.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
