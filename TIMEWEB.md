# Timeweb Cloud deployment candidate

This branch is for a controlled staging deployment, not a production security certification. The current message flow uses server-readable content; do not describe it as end-to-end encrypted. Use fake test users and no real conversations until authorization, push endpoints, key management and the message encryption design are reviewed.

## Staging build

- Timeweb Cloud App Platform → create Dockerfile project → link this GitHub repository and the `timeweb-staging` branch → root directory `/`, Dockerfile `Dockerfile`, exposed port 3001.
- Provision a separate PostgreSQL database or a verified isolated database on existing infrastructure. Do not reuse SampleFrog's database. App containers are replaceable; persist all data outside the application.
- Configure runtime environment variables in Timeweb, never in the repository:
  - `DATABASE_URL`: connection URI for the intended database with percent-encoded credentials; Neon Connect URLs with `sslmode=require&channel_binding=require` are accepted; the server normalizes these to explicit certificate verification and enables PostgreSQL SCRAM channel binding when offered. Other query options are rejected.
  - `PG_TLS_MODE=verify-full` (default), and `PG_TLS_CA`: provider CA PEM if needed. `private-network` is only for a verified private local network where non-TLS database connections are permitted.
  - **Fresh installation only:** set `FROGY_MASTER_KEY` to a cryptographically generated 32-byte random seed encoded as 64 hex characters. Back it up privately and never change it after creating accounts. The versioned HKDF derivation supplies distinct JWT, AES-GCM, and VAPID keys. Do not mix it with the following individual keys. Existing installations must keep their original keys.
  - `JWT_SECRET`: persistent strong key, 32+ characters (individual key mode).
  - `ENCRYPTION_KEY`: persistent 64 hex characters (32 bytes).
  - `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`: existing matching Web Push keys or a newly generated pair for an empty staging service.
  - `ALLOWED_ORIGINS`: exact HTTPS origin(s) assigned to the app (no path or trailing slash).
- New staging-only keys may be generated securely on the hosting system. Do not paste them in chat or commit them. For migration preserve existing keys, not new random replacements.
- Verify HTTPS, /health, two synthetic users, direct and group messages, membership changes, history after redeploy, and mobile PWA + push on the target domain.
- Do not enable automatic production deploy until acceptance. Do not change SampleFrog, its service ports or database.

## Reusing the existing Timeweb tariff

The owner selected an independent Neon Free PostgreSQL database for a clean installation.
If the existing Dockerfile app has available RAM/CPU, Timeweb App Platform
[stands](https://timeweb.cloud/docs/apps/stands) provide an independent test URL
at no extra stand fee on the same VM. Select the isolated SampleFrog
`frogy-timeweb` adapter branch and its verified commit, not the bot branch.
Use only stand-specific variables; preserve the main bot and its keys.
Once the stand URL is assigned, set `ALLOWED_ORIGINS` to its exact HTTPS origin
and redeploy before login testing. Do not inherit the bot token. The existing
1 GB machine's ability to run both apps/builds is not verified; do not upgrade
or clone to a paid service without the owner's approval. If there is not enough
capacity, the owner already authorized switching the bot service after safely
preserving its original configuration.

Verify history after a redeploy using synthetic accounts. Before real users,
follow the [backup/restore runbook](BACKUP.md) and test an independent encrypted
backup with a disposable restore target.

## Existing data migration

Determine whether an old Railway service or another host is active. If existing data needs transfer, first save a consistent PostgreSQL backup to protected storage, keep the old service live while staging the restored database, preserve `ENCRYPTION_KEY`, `JWT_SECRET`, VAPID keys, verify counts and a test conversation, then perform a controlled write freeze/final backup/cutover. Keep rollback available. Browser keys and Web Push subscriptions are origin-bound; moving domains can require re-login, reinstall/resubscribe, and careful migration of any client keys. Never wipe the old database before verified migration.

## Checks

Local production client compilation (Node 24.24), server syntax, production-env tests, and an isolated PostgreSQL 19 test with synthetic accounts passed for registration, Socket.IO chat, unauthorized history rejection, reply ownership, CORS, and history/JWT after restart. Docker image build, target Timeweb PostgreSQL TLS, domain, physical iPhone PWA and production security are not yet verified.

Official provider docs:
- https://timeweb.cloud/docs/apps/deploying-with-dockerfile
- https://timeweb.cloud/docs/dbaas/postgresql/connect-to-database
- https://timeweb.cloud/docs/apps/ssl-certificates
