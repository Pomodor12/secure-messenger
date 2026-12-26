# FROGy release gates
The application is a PWA messenger, initially on a fresh PostgreSQL database after the old
Railway service expired. Existing Railway assets are not to be deleted. No E2E claim:
the current transport uses TLS and the server encrypts message content at rest but can read it.
Do not test with real private conversations until the threat model and deployment checks are complete.

## Verified local staging checkpoint
- FROGy sticker identity, PWA icons and production frontend build.
- PostgreSQL + Socket.IO regression with synthetic users: authentication, message save and read,
  exact retry idempotency, access removal (new messages and typing no longer routed to former
  members), wrong-chat reply guard, scoped recipients, and history/JWT after restart.
- Shared local browser message caches and misleading optional key upload removed from active UI;
  local browser testing, account switching and reconnect behaviour still need end-to-end testing.
- Push-provider URL/key policy tests are offline fixtures only; actual Safari/iOS and provider deliveries unverified.

## Before staging is exposed
- [x] Persistent external PostgreSQL provisioned on the free managed plan; application not yet connected.
  Timeweb App Platform recreates containers, so do not store live PostgreSQL in a container.
- [ ] Generate production secrets inside an authorised host; store them in environment settings.
  No secrets or real chats in GitHub.
- [ ] Verify container build, HTTPS, /health, socket reconnect, and restart/redeploy history.
  Use synthetic accounts, no automatic production deploy until acceptance.
- [x] Auth request validation: strict usernames, 72-byte bcrypt ceiling for fresh accounts, same-cost dummy hash for missing users, bounded concurrent authentication and per-IP/global rate limiting (single-process).
- [ ] Verify real proxy and rate limits on hosting; review push lifecycle, broader resource limits, dependency risks.
- [x] Atomic chat creation and batch invites; strict member IDs and cardinality, transactional locked group cap; concurrent reaction persistence and unauthorized reaction rejection regression.
- [x] Persistent reaction revisions, stale/late reaction and history merge unit tests, remount ChatView per account/chat.
- [ ] Verify real-browser reconnect, concurrent membership/deletion and account switching (not covered by state-unit and server tests).
- [x] Compile Tailwind into local CSS at build time; remove external script and unsafe-inline/unsafe-eval script permissions; test served CSP, local assets and responsive/theme utility CSS.
- [ ] Real-browser CSP/visual regression (desktop and iPhone); dynamic inline styles still allowed.
- [ ] Mobile keyboard, safe-area, notification permissions, group changes and error UX on iPhone.
- [ ] Design E2E separately with reviewed protocol, identity verification, device/key lifecycle,
  group membership rotation and explicit recovery policy; no fake lock icon or silent plaintext fallback.
- [x] Independent backup wrapper and restore runbook; synthetic pg_dump fixture plus actual CMS encryption, tamper rejection and failed-pipeline tests.
- [ ] Real PostgreSQL archive backup/restore to an empty isolated target; owner-approved protected location and private key recovery.
- [ ] Publish verified test URL to the owner, then await review before claiming a stable release.

## Local checks
Install dependencies in client and server with npm ci, then:
`npm --prefix client run build`
`node server/deploy-preflight.test.cjs`
`node server/push-policy.test.cjs`
`node client/src/utils/messageState.test.cjs`
`bash scripts/backup-frogy.test.sh`
`FROGY_TEST_DISPOSABLE=yes FROGY_TEST_DATABASE_URL=<local disposable PostgreSQL URI> node server/frogy-integration-test.mjs`
The integration test writes synthetic accounts/chats to a disposable database. Do not use a production
database or a remote database address. The test only makes requests to loopback.
