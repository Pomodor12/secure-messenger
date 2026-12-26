#!/usr/bin/env bash
# Portable encrypted PostgreSQL snapshot; no credentials or dump contents are printed.
set -euo pipefail
umask 077
if [[ $# != 1 || "$1" != *.dump.cms ]]; then
  printf '%s\n' 'Usage: backup-frogy.sh /protected/path/frogy-YYYYMMDD.dump.cms' >&2
  exit 2
fi
: "${PGHOST:?Set database host through private environment settings}"
: "${PGDATABASE:?Set intended database name}"
: "${PGUSER:?Set database role}"
: "${PGPASSFILE:?Set a private libpq password file}"
: "${FROGY_BACKUP_CERT:?Set the path to the owner-verified public encryption certificate}"
: "${FROGY_BACKUP_CERT_SHA256:?Set the certificate SHA-256 fingerprint (64 hex)}"
if [[ ! "${FROGY_BACKUP_CERT_SHA256}" =~ ^[[:xdigit:]]{64}$ ]]; then
  echo 'Use a verified certificate SHA-256 fingerprint (64 hex)' >&2; exit 2
fi
if [[ ! -f "$PGPASSFILE" || ! -r "$PGPASSFILE" ]]; then
  echo 'Database password file not readable' >&2; exit 2
fi
command -v pg_dump >/dev/null
command -v openssl >/dev/null
fingerprint="$(openssl x509 -in "$FROGY_BACKUP_CERT" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':' | tr '[:lower:]' '[:upper:]')"
check="$(printf '%s' "$FROGY_BACKUP_CERT_SHA256" | tr '[:lower:]' '[:upper:]')"
[[ "$fingerprint" == "$check" ]] || { echo 'Backup certificate fingerprint does not match' >&2; exit 2; }
openssl x509 -in "$FROGY_BACKUP_CERT" -checkend 0 -noout >/dev/null
# Require certificate-verified TLS; disable ambient PostgreSQL service/password.
export PGSSLMODE=verify-full
unset PGSERVICE PGSERVICEFILE PGPASSWORD
out="$1"
parent="$(dirname -- "$out")"
[[ -d "$parent" && ! -e "$out" && ! -L "$out" ]] || { echo 'Output already exists or directory missing' >&2; exit 2; }
tmp="$(mktemp "$parent/.frogy-backup.XXXXXXXX")"
trap 'rm -f -- "$tmp"' EXIT
# Consistent pg_dump snapshot, streamed directly into standard CMS
# AuthEnvelopedData (AES-256-GCM, RSA-OAEP/SHA-256); no plaintext dump file.
pg_dump --no-password --format=custom --no-owner --no-acl |
  openssl cms -encrypt -binary -stream -outform DER -aes-256-gcm \
    -recip "$FROGY_BACKUP_CERT" -keyopt rsa_padding_mode:oaep \
    -keyopt rsa_oaep_md:sha256 -out "$tmp"
# Publish only after both programs succeed. Hard link is atomic and refuses overwrite.
[[ -s "$tmp" ]]
ln -- "$tmp" "$out"
printf 'Encrypted database snapshot saved.\n'
