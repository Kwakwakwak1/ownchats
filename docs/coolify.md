# Run OwnChats on Coolify

The self-hosted app starts with one empty SQLite database. There is no automatic import from D1. One Node process handles HTTP requests, webhook work and the minute timer. Keep one replica and disable overlapping rollouts. A network outage or server downtime also stops polling and retries until the app is back.

## Linked Social accounts

Open [Linked accounts](https://chat.kwakwakwak.com/social) after signing in. The menu at the top left also switches accounts. Instagram campaigns, messages, exports and leads use separate databases. All accounts share the same dashboard administrator, persistent volume, Meta app and callback. Anyone with dashboard access can manage every linked account.

The primary account stays at the root URL in `ownchats.sqlite`. Other accounts have a fixed `/ig/<Instagram ID>` prefix and an `ig-<Instagram ID>.sqlite` database. A handle change in Social does not change the database. An inactive account drops out of the worker and webhook routes on the next sync. Its database remains on disk. If sync stops, Chat keeps the last accepted roster. Check the sync time on the directory page.

The Social API's Coolify task **Sync Social accounts to OwnChats** runs `python -I /opt/ownchats-social-sync.py` every ten minutes. Coolify mounts [the sync script](../selfhost/sync-social.py) at that path. It reads platform, external ID, handle and status in a read-only transaction. The script signs the timestamped snapshot with the shared Meta app secret. It sends no credentials or publishing tokens. Rotating the app secret requires updating both services. Update the managed file and the live container together when changing the script.

Facebook and TikTok entries link back to Social. For a new Instagram account, authorize the selected profile through its **Set up** link. The shared callback uses signed state to choose the account. Only use [the grant helper](../selfhost/link-grant.mjs) when the primary portfolio grant already explicitly includes the target Instagram profile. It checks the ID and username before subscribing and saving. A separate business portfolio needs its own authorization.

To verify linked accounts from the Coolify host, bundle the read-only diagnostic and pipe it to the service container. It reports identity, permissions, subscriptions, scheduler status, media reads and the number of active campaigns. No test messages are sent.

```sh
node_modules/.bin/esbuild selfhost/verify-links.mjs --bundle --platform=node --target=node24 --format=esm --outfile=dist/verify-links.mjs
orb -m coolify sudo -n docker exec -i "$CHAT_CONTAINER" node --input-type=module - < dist/verify-links.mjs
```

## Kwakworks deployment

The Kwakworks service uses [this Compose file](../selfhost/kwakworks.compose.yaml) in the Coolify social project. Its image is built locally inside the Coolify VM. There is no registry push or automatic deployment from GitHub. The app listens on internal port 3000. Coolify routes HTTP from the tunnel, which terminates public HTTPS at `chat.kwakwakwak.com`.

Coolify generated the initial password in `SERVICE_PASSWORD_64_KWAKWORKS` and passes it to the app as `ADMIN_PASSWORD`. Keep the existing Coolify service, secret and named volume across updates. A new service would generate a different secret and use a new volume.

To update from the Mac hosting the VM, pick a fresh image tag in the Compose file, run the tests below and build from the repository root.

```sh
image=$(awk '/^    image: / {print $2}' selfhost/kwakworks.compose.yaml)
COPYFILE_DISABLE=1 tar --format ustar -czf - Dockerfile .dockerignore package.json package-lock.json src migrations selfhost | orb -m coolify sudo -n docker build -t "$image" -
orb -m coolify sudo -n docker run --rm --network none -i "$image" node --input-type=module - < selfhost/http.test.mjs
```

After a successful image test and backup, change only the image tag in the existing service and redeploy it. Verify the health check, setup URL, volume and scheduler. Retain the previous image for rollback.

## Before deploying

1. Run `npm ci`, `npm run check`, `npm run test:instances`, `npm test` and `npm run test:selfhost` with Node 24. The last command runs a real HTTP server on loopback, checks SQLite migrations and rollback, and runs the application tests with a SQLite database. The four D1 row-read tests run only in the original suite.
2. Build with `docker build -t ownchats:test .`. Test the image with `docker run --rm --network none -i ownchats:test node --input-type=module - < selfhost/http.test.mjs`. This uses temporary data and a generated test password. Allow a little over a minute to check the scheduled job.
3. Choose an unused hostname. For a private repository, grant the Coolify GitHub App access to this repository or use a read-only deploy key. Select the branch containing the Dockerfile. Keep automatic deployments off until the instance has been checked.

## Application settings

| Coolify field | Value |
| --- | --- |
| Build pack | Dockerfile at the repository root |
| Exposed port | `3000` on the internal network only |
| Health check | `GET /health` returns `200` |
| Persistent storage | Unique named volume mounted at `/data`, writable by the image's node user (UID 1000) |
| Runtime variable `PUBLIC_URL` | External HTTPS origin, for example `https://chat.example.com`, without a path |
| Runtime secret `ADMIN_PASSWORD` | A unique long password entered directly by the owner, at least 12 characters |
| Stop grace period | 30 seconds or longer |

Keep the password out of build arguments, Git, logs and chat. It also protects the stored Instagram credentials. Save it in a password manager. Changing it requires reconnecting Instagram and replacing stored secrets. Optional runtime settings are `LEAD_WEBHOOK_SECRET` and `APP_SWITCHER`. This container uses password sign-in.

If TLS terminates at an existing Cloudflare Tunnel, route the hostname through that tunnel to the HTTP reverse proxy and configure the Coolify domain for that HTTP hop. Keep `PUBLIC_URL` set to the browser-facing HTTPS origin. Avoid publishing a raw host port. The app derives the login limit from the connecting socket. Users behind one reverse proxy share that limit.

## Verify and maintain

- Check the public `/health` and `/login` routes. Sign in, open `/setup`, and verify that the callback hostname is correct. Restart once and confirm the same setup values remain. A successful health check confirms the app can read SQLite. It does not test Instagram or the timer.
- The timer updates the `alerts_at` setting about every five minutes. Once a read token has been configured, the authenticated `/api/health` response includes `checked_at`.
- Give each account its own Meta app. Complete the checklist in `/setup`. Test only with the owner's approval and an account designated for testing. Keep the old bot off for any post being tested to avoid competing replies.
- Before an upgrade, stop the container and back up the whole volume, including any WAL files. Keep backups private. Startup applies outstanding SQL migrations transactionally by full filename. To roll back a schema change, restore the matching backup with the previous image before restarting.

## Engagement

Social calls the self-hosted POST /social/engagement/{Instagram ID} endpoint with a timestamped, domain-separated signature using the existing shared Meta app secret. The route and signed account must match the connected Instagram profile in the active roster. Each profile has its own library, bindings and counts. The previous unqualified URL still addresses only the original account. Deploy Chat before the Social API, then the web app. Check Engagement for the connection status and the existing campaign counts. Creating a template never enables replies. Scheduling requires one Instagram target belonging to the selected library, a matching caption and explicit approval. Pause a Social campaign from Engagement. Archiving a template only removes it from future selections.

The Social worker waits for confirmed publication, then retries the same target independently of publishing. A missing or inferred media ID requires manual review. If activation is unconfirmed, check Chat before retrying. A retry cannot publish the post or create a second campaign for an existing binding. Social campaigns use the usual OwnChats comment matching and one private reply with a link. Keep shared shortcuts and comment likes off.
