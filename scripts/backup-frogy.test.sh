#!/usr/bin/env bash
# Tests wrapper and real CMS authenticated encryption; pg_dump is a synthetic fixture here.
set -euo pipefail
umask 077
repo="$(cd "$(dirname "$0")/.." && pwd)"
root="$(mktemp -d)"
trap 'rm -rf -- "$root"' EXIT
mkdir "$root/bin"
openssl req -x509 -newkey rsa:3072 -nodes -days 1 -subj '/CN=FROGy synthetic test' \
  -keyout "$root/key.pem" -out "$root/cert.pem" >/dev/null 2>&1
export FROGY_BACKUP_CERT="$root/cert.pem" FROGY_BACKUP_CERT_SHA256
FROGY_BACKUP_CERT_SHA256="$(openssl x509 -in "$FROGY_BACKUP_CERT" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':')"
export PGHOST=fixture.invalid PGDATABASE=frogy_fixture PGUSER=fixture PGPASSFILE="$root/pgpass"
touch "$PGPASSFILE"; chmod 600 "$PGPASSFILE"
export PATH="$root/bin:$PATH"
cat > "$root/bin/pg_dump" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$PGSSLMODE" == verify-full && ! -v PGPASSWORD && ! -v PGSERVICE ]]
printf 'PGDMP synthetic message archive\n'
if [[ "${FAIL_DUMP:-0}" == 1 ]]; then exit 7; fi
MOCK
chmod +x "$root/bin/pg_dump"
bash "$repo/scripts/backup-frogy.sh" "$root/success.dump.cms"
openssl cms -decrypt -binary -inform DER -in "$root/success.dump.cms" \
  -recip "$root/cert.pem" -inkey "$root/key.pem" -out "$root/restored"
printf 'PGDMP synthetic message archive\n' | cmp - "$root/restored"
if bash "$repo/scripts/backup-frogy.sh" "$root/success.dump.cms"; then exit 1; fi
if FAIL_DUMP=1 bash "$repo/scripts/backup-frogy.sh" "$root/failure.dump.cms"; then exit 1; fi
[[ ! -e "$root/failure.dump.cms" ]]
if FROGY_BACKUP_CERT_SHA256="$(printf '%064d' 0)" bash "$repo/scripts/backup-frogy.sh" "$root/wrong.dump.cms"; then exit 1; fi
[[ ! -e "$root/wrong.dump.cms" ]]
python - "$root/success.dump.cms" "$root/tamper.cms" <<'PY'
import sys
a=bytearray(open(sys.argv[1],'rb').read())
a[-8] ^= 0x80
open(sys.argv[2],'wb').write(a)
PY
if openssl cms -decrypt -binary -inform DER -in "$root/tamper.cms" \
  -recip "$root/cert.pem" -inkey "$root/key.pem" -out "$root/tamper" 2>/dev/null; then exit 1; fi
echo 'PASS: TLS policy, CMS roundtrip, fingerprint, authentication failure, no overwrite, failed dump never published (synthetic pg_dump fixture)'
