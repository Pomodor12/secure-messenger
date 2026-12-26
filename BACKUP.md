# FROGy independent backup and restore runbook

Neon Free is persistent, but its short point-in-time restore window is not a
portable backup. Do not rely on a Timeweb container filesystem (or solely on a
Neon restore branch). Never publish a backup, database password, master key,
or backup private key in GitHub, chat, logs, or a public file directory.

## Before real users

1. Keep the existing FROGY_MASTER_KEY in the owner's password manager; make a
   separately protected recovery copy. Do not rotate or regenerate it to fix a
   deployment. Without the matching key an encrypted message backup is not
   sufficient to recover the messages.
2. On the owner's protected machine, generate an RSA 3072-bit backup encryption
   key with an encrypted private key and corresponding X.509 certificate using
   OpenSSL 3. Keep the private key offline (not on the Timeweb host).
   For example, in a protected directory with umask 077:

       openssl req -x509 -newkey rsa:3072 -days 730 -sha256 \
         -subj '/CN=FROGy backup owner' -keyout backup-private.pem -out backup-public.pem
       openssl x509 -in backup-public.pem -noout -fingerprint -sha256

   Record the fingerprint separately and verify it directly before using the public
   certificate for encryption. Expiry is a reminder to create and test a new
   certificate, not to discard the private key needed for old backups.
3. On an authorized machine with PostgreSQL 16 or newer client tools and
   OpenSSL 3, configure `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` and
   `PGPASSFILE` for the Neon **direct** endpoint, using an owner-approved,
   private mode-0600 libpq password file. Set `PGSSLROOTCERT` to a trusted
   provider/system CA bundle if required. The script enforces verify-full TLS.
   Set `FROGY_BACKUP_CERT` to the verified public certificate path and
   `FROGY_BACKUP_CERT_SHA256` to the recorded fingerprint without colons.
   Do not use the connection URI on the command line.
4. Save an encrypted archive to a restricted independent storage location:

       bash scripts/backup-frogy.sh /protected/backups/frogy-2026-12-26.dump.cms

   This pipes the consistent custom-format pg_dump directly into OpenSSL CMS
   authenticated encryption (AES-256-GCM; RSA-OAEP/SHA-256). No plaintext file
   is created during backup. Existing output files are never overwritten.
   Check the backup exists, then copy only the encrypted file to a separate
   protected storage location that the owner controls. Keep the private key and
   FROGY_MASTER_KEY separate from the archive and each other.
5. On a protected, encrypted local filesystem, decrypt the archive into a
   private temporary file, and check the decrypt command **succeeds** before
   restore. Do not use unauthenticated partial output:

       umask 077
       openssl cms -decrypt -binary -inform DER -in frogy-2026-12-26.dump.cms \
         -recip backup-public.pem -inkey backup-private.pem -out restored.dump
       pg_restore --list restored.dump

   Use a new isolated, empty disposable database (not the Neon production
   database), verify its endpoint and database name, and run
   `pg_restore --exit-on-error --single-transaction --no-owner --no-acl
   --dbname=YOUR_EMPTY_DISPOSABLE_DATABASE restored.dump` with that target's
   separate private libpq configuration. Never use --clean against a real
   database. Remove the plaintext temporary file after the test.
6. Start a test-only FROGy instance pointed to the restored database with the
   matching **test** master key. With synthetic accounts verify login, messages,
   reactions, attachments, chat membership, and message decryption. Keep
   acceptance evidence and dates, not message content or keys. For real data the
   owner must approve the protected backup destination and restore site.
7. Agree on a recurring backup schedule and retention once the deployment is
   working (e.g., daily, 7 daily + 4 weekly, subject to resource limits).
   Verify backup success and periodically repeat a restore drill. Keep at least
   one independent encrypted copy. Do not schedule production backups until tool
   access and storage are authorized and the first actual restore has passed.

## Current verification

`bash scripts/backup-frogy.test.sh` exercises real CMS encryption/decryption,
certificate fingerprint verification, authenticated decryption failure after
tampering, non-overwrite and failed-dump publication behavior with a **synthetic
pg_dump fixture**. This environment does not have pg_dump/pg_restore installed,
so a real PostgreSQL archive export/restore and the Neon backup destination are
NOT yet verified. No production secret or database contents were accessed.
