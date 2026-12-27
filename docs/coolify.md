# Run OwnChats on Coolify

Use one Dockerfile application per Instagram account. This starts an empty SQLite database, with no import from D1. The Node process handles HTTP requests, webhook work and the minute timer. Keep one replica per database and disable overlapping rollouts. A network outage or server downtime also stops polling and retries until the app is back.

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
