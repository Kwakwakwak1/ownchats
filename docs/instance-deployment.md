# Isolated account deployments

Maintain one Git history while deploying separate Workers and D1 databases for each Instagram account. The account profiles in `scripts/instance-config.mjs` are local deployment conventions, not shared runtime state.

## Before deploying

- Choose the Cloudflare account and verify its Workers Free limits and current usage.
- Create one unique D1 database per account. Use the UUID shown by Cloudflare.
- Never publish a password, access token, app secret, or production database export. Use a unique admin password per Worker.

## Build and configure

```bash
npm ci
npm run check
npm run test:instances
npm test
npm run instance:config -- kwakworks <D1_UUID>
npx wrangler deploy --dry-run --config wrangler.kwakworks.json
```

The config generator validates the profile and database UUID, blocks duplicate local database assignments, and refuses to silently rebind an existing instance. The generated JSON is ignored by Git. Check the Worker and binding in the dry-run output against Cloudflare's dashboard. The check only covers the configs available in the current checkout.

Once the target has been verified:

```bash
npx wrangler d1 migrations apply DB --remote --config wrangler.kwakworks.json
npx wrangler deploy --config wrangler.kwakworks.json
npx wrangler secret put ADMIN_PASSWORD --config wrangler.kwakworks.json
```

Enter the password directly into the secret prompt. Open the new Worker URL and complete `/setup`.
Do not run the root deploy script for these isolated deployments. For another Instagram account, repeat using that account's profile, unique D1 UUID, unique Worker secret and separate Meta app.

Check signed webhook verification, correct connected account, a single keyword on a dedicated test post, duplicate event handling, DM and public reply delivery, and ordinary nonmatching comments. Turn off the test campaign when done. Leave follow gating disabled. Review live D1 row reads/writes and Worker CPU before extending the rollout.

## Verification and remaining risks

The authentication change treats malformed cookie encoding as unauthenticated, restricts post-login redirects to local admin routes, and applies the existing origin check to login requests. Tests use synthetic credentials and URLs. The account generator is local-only; it does not create or deploy cloud resources.

The initial check passed TypeScript, all 631 Workers tests across 36 test files, two account configuration tests and a Wrangler dry-run. Real Meta access, live delivery, and production usage still need verification. Each account isolates data and secrets, but all Workers under one Cloudflare account share plan limits and provider enforcement.
