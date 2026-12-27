import { afterAll } from "vitest";
import { migrations, openDatabase } from "./sqlite.mjs";

export const env = {
  DB: openDatabase(":memory:"),
  UPGRADE_DB: openDatabase(":memory:"),
  TEST_MIGRATIONS: migrations(),
  ADMIN_PASSWORD: "test-admin-password-123",
  ACCESS_TEAM: "", ACCESS_AUD: "", PUBLIC_URL: "", APP_SWITCHER: "",
};
afterAll(() => {
  env.DB.close();
  env.UPGRADE_DB.close();
});
export const applyD1Migrations = (db, files) => db.migrate(files);
export const createScheduledController = () => ({});
export function createExecutionContext() {
  const work = [];
  return { waitUntil: promise => work.push(promise), work };
}
export const waitOnExecutionContext = context => Promise.all(context.work);
