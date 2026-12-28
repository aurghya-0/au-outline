#!/usr/bin/env bash
# One-click Ubuntu/Debian VPS deployment (lightweight, no Docker/Go/Node build on VPS):
#   prebuilt Linux server tarball + host PostgreSQL + systemd + host Caddy HTTPS.
# Existing Caddy sites for other domains are left untouched; ports 80/443 held by
# another process are never stopped.
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="$ROOT_DIR/.env"
CADDYFILE="${AU_OUTLINE_CADDYFILE:-/etc/caddy/Caddyfile}"
CADDY_CONF_DIR="$(dirname -- "$CADDYFILE")/conf.d"
SITE_FILE="$CADDY_CONF_DIR/au-outline.caddy"
DOMAIN="${1:-${AU_OUTLINE_DOMAIN:-}}"
APP_DIR="/opt/au-outline"
DATA_DIR="/var/lib/au-outline"
SERVICE_NAME="au-outline"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
APP_USER="au-outline"

usage() {
  cat <<'EOF'
Usage: sudo bash deploy/deploy.sh [domain]

Deploys Au Outline on an Ubuntu/Debian VPS from a prebuilt release tarball:
  - prompts for the domain when omitted
  - downloads au-outline-sync-linux-<amd64|arm64>.tar.gz from the matching GitHub
    Release (override with AU_OUTLINE_SERVER_TARBALL=/path/to/tarball or
    AU_OUTLINE_RELEASE_TAG=vX.Y.Z); verifies SHA256SUMS.txt
  - installs PostgreSQL and Caddy when missing
  - writes/updates .env (random Postgres password, free loopback app port)
  - creates the Postgres role/database and installs the binary + web SPA under
    /opt/au-outline, with blobs in /var/lib/au-outline
  - runs au-outline as a systemd service on 127.0.0.1
  - adds one Caddy site block and imports it into the existing /etc/caddy/Caddyfile
  - reloads Caddy and checks HTTPS when DNS already resolves

No Docker, Go, Node or VPS-side compilation is needed. Existing Caddy domains are
preserved. If another process is listening on 80/443, the script exits without
stopping it; put both services behind Caddy (or free the ports) first. Point the
domain's A/AAAA record at this VPS and allow TCP 80/443.
EOF
}

info() { printf '==> %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi
if [[ $# -gt 1 ]]; then
  usage >&2
  exit 2
fi

# Re-run under sudo so a single command works for non-root VPS users.
if [[ "$(id -u)" -ne 0 ]]; then
  if command -v sudo >/dev/null 2>&1; then
    info "Requesting root privileges with sudo..."
    preserved_env=(AU_OUTLINE_DOMAIN="$DOMAIN")
    for key in AU_OUTLINE_CADDYFILE AU_OUTLINE_RELEASE_TAG AU_OUTLINE_SERVER_TARBALL AU_OUTLINE_SERVER_URL AU_OUTLINE_SHA256; do
      if [[ -n "${!key:-}" ]]; then
        preserved_env+=("${key}=${!key}")
      fi
    done
    args=()
    if [[ -n "$DOMAIN" ]]; then
      args+=("$DOMAIN")
    fi
    exec sudo -- env "${preserved_env[@]}" bash "$SCRIPT_DIR/deploy.sh" "${args[@]}"
  fi
  die "Run as root (sudo $0)."
fi

normalize_domain() {
  local d="$1"
  d="${d#http://}"
  d="${d#https://}"
  d="${d%%/*}"
  d="${d%.}"
  d="$(printf '%s' "$d" | tr '[:upper:]' '[:lower:]')"
  printf '%s' "$d"
}

if [[ -z "$DOMAIN" ]]; then
  [[ -t 0 ]] || die "Pass a domain name, e.g. $0 notes.example.com"
  read -r -p "Domain name for Au Outline (e.g. notes.example.com): " DOMAIN
fi
DOMAIN="$(normalize_domain "$DOMAIN")"
[[ -n "$DOMAIN" ]] || die "Domain name is required."
[[ ${#DOMAIN} -le 253 ]] || die "Domain name is too long."
[[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] \
  || die "Invalid domain '$DOMAIN' (use a DNS hostname like notes.example.com, without scheme, port or path)."

[[ -f "$ROOT_DIR/package.json" && -f "$ROOT_DIR/.env.example" ]] \
  || die "Run this script from the Au Outline repository (package.json/.env.example not found)."
command -v systemctl >/dev/null 2>&1 \
  || die "systemd is required (Ubuntu/Debian VPS)."

case "$(uname -m)" in
  x86_64|amd64) server_arch="amd64" ;;
  aarch64|arm64) server_arch="arm64" ;;
  *) die "Unsupported CPU architecture '$(uname -m)'; release tarballs exist for amd64 and arm64." ;;
esac
SERVER_ASSET="au-outline-sync-linux-${server_arch}.tar.gz"

release_tag="${AU_OUTLINE_RELEASE_TAG:-}"
if [[ -z "$release_tag" ]]; then
  version="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT_DIR/package.json" | head -n1 || true)"
  [[ -n "$version" ]] || die "Could not read package.json version; set AU_OUTLINE_RELEASE_TAG=vX.Y.Z."
  release_tag="v${version}"
fi
RELEASE_BASE_URL="https://github.com/aurghya-0/au-outline/releases/download/${release_tag}"

WORK_TMP="$(mktemp -d)"
cleanup_tmp() { rm -rf -- "$WORK_TMP"; }
trap cleanup_tmp EXIT

env_get() {
  local key="$1"
  [[ -f "$ENV_FILE" ]] || return 0
  sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1
}

env_set() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp "${ENV_FILE}.tmp.XXXXXX")"
  if [[ -f "$ENV_FILE" ]]; then
    awk -v key="$key" -v value="$value" '
      BEGIN { found = 0 }
      index($0, key "=") == 1 {
        if (!found) { print key "=" value; found = 1 }
        next
      }
      { print }
      END { if (!found) print key "=" value }
    ' "$ENV_FILE" > "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" > "$tmp"
  fi
  chmod 600 "$tmp"
  mv -- "$tmp" "$ENV_FILE"
}

check_web_ports() {
  local lines line proc
  if ! command -v ss >/dev/null 2>&1; then
    warn "ss not found; skipping port 80/443 preflight."
    return 0
  fi
  lines="$(ss -H -ltnp 2>/dev/null | awk '$4 ~ /:(80|443)$/ { print }' || true)"
  [[ -n "$lines" ]] || return 0
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    if [[ "$line" == *'"caddy"'* ]]; then
      continue
    fi
    proc="${line#*users:}"
    die "Port 80 or 443 is already in use by another service (${proc:-unknown process}). This script will not stop it. If you already have a Caddy instance serving other domains, make sure Caddy owns 80/443 and rerun; otherwise migrate/free that service first."
  done <<< "$lines"
}

select_app_port() {
  local existing="$1" port=8787
  if [[ "$existing" =~ ^[0-9]+$ ]] && (( existing >= 1024 && existing <= 65535 )) \
    && [[ "$existing" != "80" && "$existing" != "443" && "$existing" != "2019" ]]; then
    printf '%s' "$existing"
    return 0
  fi
  if command -v ss >/dev/null 2>&1; then
    while (( port < 8887 )); do
      if ! ss -H -ltn 2>/dev/null | awk -v suffix=":$port" '$4 ~ (suffix "$") { found = 1 } END { exit found ? 0 : 1 }'; then
        printf '%s' "$port"
        return 0
      fi
      port=$((port + 1))
    done
    die "No free loopback port found in 8787-8886; set APP_PORT in .env and rerun."
  fi
  printf '%s' "$port"
}

ensure_curl() {
  if command -v curl >/dev/null 2>&1; then
    return 0
  fi
  command -v apt-get >/dev/null 2>&1 \
    || die "curl is missing and apt-get is unavailable; install curl, then rerun."
  info "Installing curl prerequisites..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y curl ca-certificates
}

ensure_postgres() {
  if ! command -v psql >/dev/null 2>&1 || ! command -v pg_isready >/dev/null 2>&1; then
    command -v apt-get >/dev/null 2>&1 \
      || die "PostgreSQL is missing and apt-get is unavailable; install PostgreSQL, then rerun."
    info "Installing PostgreSQL..."
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -y
    apt-get install -y postgresql
  fi
  if command -v systemctl >/dev/null 2>&1; then
    systemctl enable --now postgresql >/dev/null 2>&1 || systemctl start postgresql >/dev/null 2>&1 || true
  fi
  local ready=0
  for _ in $(seq 1 30); do
    if command -v pg_isready >/dev/null 2>&1 && pg_isready -q >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 1
  done
  [[ "$ready" -eq 1 ]] || die "PostgreSQL is not accepting connections; check: systemctl status postgresql"
}

ensure_app_user() {
  if ! id -u "$APP_USER" >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER" \
      || die "Could not create service user $APP_USER."
  fi
  install -d -m 0755 "$APP_DIR"
  install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$DATA_DIR" "$DATA_DIR/blobs"
  chown -R "$APP_USER:$APP_USER" "$DATA_DIR"
}

download_server() {
  local dest="$WORK_TMP/$SERVER_ASSET" extract="$WORK_TMP/app"
  rm -rf "$extract"
  mkdir -p "$extract"
  if [[ -n "${AU_OUTLINE_SERVER_TARBALL:-}" ]]; then
    [[ -f "$AU_OUTLINE_SERVER_TARBALL" ]] \
      || die "AU_OUTLINE_SERVER_TARBALL does not exist: $AU_OUTLINE_SERVER_TARBALL"
    info "Using local server tarball: $AU_OUTLINE_SERVER_TARBALL"
    cp -- "$AU_OUTLINE_SERVER_TARBALL" "$dest"
  else
    local url="${AU_OUTLINE_SERVER_URL:-$RELEASE_BASE_URL/$SERVER_ASSET}"
    info "Downloading ${SERVER_ASSET} (${release_tag})..."
    if ! curl -fsSL "$url" -o "$dest"; then
      die "Could not download $url. Check the release exists, or set AU_OUTLINE_RELEASE_TAG / AU_OUTLINE_SERVER_TARBALL."
    fi
    if [[ -n "${AU_OUTLINE_SHA256:-}" ]]; then
      local actual
      actual="$(sha256sum "$dest" | awk '{print $1}')"
      [[ "$actual" == "${AU_OUTLINE_SHA256,,}" ]] || die "SHA-256 mismatch for ${SERVER_ASSET}."
    elif [[ -z "${AU_OUTLINE_SERVER_URL:-}" ]]; then
      local sums="$WORK_TMP/SHA256SUMS.txt" expected actual
      if ! curl -fsSL "$RELEASE_BASE_URL/SHA256SUMS.txt" -o "$sums"; then
        die "Could not download SHA256SUMS.txt for ${release_tag}; refusing to install an unverified binary."
      fi
      expected="$(awk -v name="$SERVER_ASSET" '$2 == name { print $1; exit }' "$sums")"
      [[ -n "$expected" ]] || die "No checksum entry for ${SERVER_ASSET} in SHA256SUMS.txt."
      actual="$(sha256sum "$dest" | awk '{print $1}')"
      [[ "$actual" == "$expected" ]] || die "SHA-256 mismatch for ${SERVER_ASSET}; download may be corrupted."
    fi
  fi
  if ! tar -xzf "$dest" -C "$extract"; then
    die "Could not extract ${SERVER_ASSET}."
  fi
  [[ -x "$extract/au-outline-sync" ]] || die "${SERVER_ASSET} is missing the au-outline-sync binary."
  [[ -f "$extract/dist-web/index.html" ]] || die "${SERVER_ASSET} is missing dist-web/index.html."
}

install_server() {
  install -m 0755 "$WORK_TMP/app/au-outline-sync" "$APP_DIR/au-outline-sync.new"
  mv -f "$APP_DIR/au-outline-sync.new" "$APP_DIR/au-outline-sync"
  rm -rf "$APP_DIR/dist-web.new"
  cp -a "$WORK_TMP/app/dist-web" "$APP_DIR/dist-web.new"
  chmod -R a+rX "$APP_DIR/dist-web.new"
  rm -rf "$APP_DIR/dist-web"
  mv "$APP_DIR/dist-web.new" "$APP_DIR/dist-web"
}

write_service() {
  local tmp
  tmp="$(mktemp "${SERVICE_FILE}.XXXXXX")"
  cat > "$tmp" <<EOF
[Unit]
Description=Au Outline sync server
Documentation=https://github.com/aurghya-0/au-outline
Wants=network-online.target
After=network-online.target postgresql.service

[Service]
Type=simple
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=${APP_DIR}/au-outline-sync
Restart=on-failure
RestartSec=2
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${DATA_DIR}

[Install]
WantedBy=multi-user.target
EOF
  chmod 644 "$tmp"
  mv -- "$tmp" "$SERVICE_FILE"
}

ensure_caddy() {
  if command -v caddy >/dev/null 2>&1; then
    return 0
  fi
  command -v apt-get >/dev/null 2>&1 \
    || die "Caddy is missing and apt-get is unavailable; install Caddy 2, then rerun."
  info "Installing Caddy..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https gnupg ca-certificates
  install -d -m 0755 /usr/share/keyrings
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
    | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
    > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
}

# Preflight before installing or changing anything.
check_web_ports

# Resolve and persist deployment settings.
env_existed=0
[[ -f "$ENV_FILE" ]] && env_existed=1
app_port="$(select_app_port "$(env_get APP_PORT)")"

if [[ "$env_existed" -eq 0 ]]; then
  cp "$ROOT_DIR/.env.example" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
fi

db_password="$(env_get POSTGRES_PASSWORD)"
if [[ -z "$db_password" || "$db_password" == "replace-with-a-long-random-hex-password" ]]; then
  if command -v openssl >/dev/null 2>&1; then
    db_password="$(openssl rand -hex 24)"
  else
    db_password="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  fi
  env_set POSTGRES_PASSWORD "$db_password"
fi
[[ "$db_password" =~ ^[A-Za-z0-9._~-]+$ ]] \
  || die "POSTGRES_PASSWORD must contain only URL-safe characters (letters, digits, . _ ~ -); regenerate with openssl rand -hex 24."

if [[ -z "$(env_get POSTGRES_USER)" ]]; then env_set POSTGRES_USER "au_outline"; fi
if [[ -z "$(env_get POSTGRES_DB)" ]]; then env_set POSTGRES_DB "au_outline"; fi
pg_user="$(env_get POSTGRES_USER)"
pg_db="$(env_get POSTGRES_DB)"
[[ "$pg_user" =~ ^[a-z_][a-z0-9_]*$ ]] || die "POSTGRES_USER must be a lowercase identifier (letters, digits, underscore)."
[[ "$pg_db" =~ ^[a-z_][a-z0-9_]*$ ]] || die "POSTGRES_DB must be a lowercase identifier (letters, digits, underscore)."
if [[ -z "$(env_get AU_OUTLINE_SIGNUP)" ]]; then env_set AU_OUTLINE_SIGNUP "open"; fi
if [[ -z "$(env_get AU_OUTLINE_QUOTA_BYTES)" ]]; then env_set AU_OUTLINE_QUOTA_BYTES "1073741824"; fi
if [[ -z "$(env_get AU_OUTLINE_TOMBSTONE_DAYS)" ]]; then env_set AU_OUTLINE_TOMBSTONE_DAYS "30"; fi
env_set APP_PORT "$app_port"
env_set AU_OUTLINE_PUBLIC_URL "https://${DOMAIN}"
env_set AU_OUTLINE_TRUST_PROXY "1"
env_set AU_OUTLINE_DOMAIN "$DOMAIN"
env_set AU_OUTLINE_LISTEN "127.0.0.1:${app_port}"
env_set AU_OUTLINE_DATA_DIR "$DATA_DIR"
env_set AU_OUTLINE_WEB_DIR "$APP_DIR/dist-web"
env_set DATABASE_URL "postgres://${pg_user}:${db_password}@127.0.0.1:5432/${pg_db}?sslmode=disable"
chmod 600 "$ENV_FILE"

ensure_curl
download_server
ensure_postgres

info "Configuring PostgreSQL role '${pg_user}' and database '${pg_db}'..."
if ! runuser --user postgres -- psql -v ON_ERROR_STOP=1 -X -q \
  -v role="$pg_user" -v pass="$db_password" -v db="$pg_db" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'role', :'pass')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'role') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'role', :'pass') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'db', :'role')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db') \gexec
SQL
then
  die "Could not configure PostgreSQL role/database. Check PostgreSQL logs and rerun."
fi

ensure_app_user
info "Installing Au Outline to ${APP_DIR}..."
install_server
write_service

info "Starting Au Outline (systemd service ${SERVICE_NAME}) on 127.0.0.1:${app_port}..."
systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
if ! systemctl restart "$SERVICE_NAME"; then
  systemctl --no-pager status "$SERVICE_NAME" || true
  journalctl -u "$SERVICE_NAME" -n 80 --no-pager || true
  die "The ${SERVICE_NAME} service failed to start. Fix the error above and rerun."
fi

healthy=0
for _ in $(seq 1 60); do
  if [[ "$(curl -fsS --max-time 2 "http://127.0.0.1:${app_port}/api/health" 2>/dev/null || true)" == *'"ok":true'* ]]; then
    healthy=1
    break
  fi
  sleep 1
done
if [[ "$healthy" -ne 1 ]]; then
  systemctl --no-pager status "$SERVICE_NAME" || true
  journalctl -u "$SERVICE_NAME" -n 100 --no-pager || true
  die "The app did not become healthy on 127.0.0.1:${app_port}. Check the logs above, then rerun."
fi

ensure_caddy

# Configure host Caddy without touching any other site blocks.
backup_dir="$WORK_TMP/caddy-backup"
mkdir -p "$backup_dir"
had_caddyfile=0
had_site=0
if [[ -f "$CADDYFILE" ]]; then
  cp -a -- "$CADDYFILE" "$backup_dir/Caddyfile"
  had_caddyfile=1
fi
if [[ -f "$SITE_FILE" ]]; then
  cp -a -- "$SITE_FILE" "$backup_dir/site.caddy"
  had_site=1
fi

rollback_caddy() {
  if [[ "$had_caddyfile" -eq 1 ]]; then
    cp -a -- "$backup_dir/Caddyfile" "$CADDYFILE"
  else
    rm -f -- "$CADDYFILE"
  fi
  if [[ "$had_site" -eq 1 ]]; then
    cp -a -- "$backup_dir/site.caddy" "$SITE_FILE"
  else
    rm -f -- "$SITE_FILE"
  fi
}

install -d -m 0755 "$CADDY_CONF_DIR"
site_tmp="$(mktemp "$CADDY_CONF_DIR/.au-outline.XXXXXX")"
cat > "$site_tmp" <<EOF
# Managed by au-outline deploy/deploy.sh. Do not edit; rerun the script instead.
${DOMAIN} {
    encode zstd gzip
    reverse_proxy 127.0.0.1:${app_port}
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options nosniff
        Referrer-Policy no-referrer
        -Server
    }
}
EOF
chmod 644 "$site_tmp"
mv -- "$site_tmp" "$SITE_FILE"

import_line="import ${CADDY_CONF_DIR}/*.caddy"
if [[ ! -f "$CADDYFILE" ]]; then
  printf '%s\n' "$import_line" > "$CADDYFILE"
  chmod 644 "$CADDYFILE"
else
  escaped_conf_dir="${CADDY_CONF_DIR//./\\.}"
  if ! grep -Eq "^[[:space:]]*import[[:space:]]+${escaped_conf_dir}/\*" "$CADDYFILE"; then
    printf '\n%s\n' "$import_line" >> "$CADDYFILE"
  fi
fi

info "Validating Caddy configuration..."
if ! caddy validate --config "$CADDYFILE" --adapter caddyfile; then
  rollback_caddy
  die "Caddy rejected the new configuration; the previous Caddy config was restored."
fi

info "Reloading Caddy..."
if ! systemctl reload-or-restart caddy; then
  rollback_caddy
  systemctl start caddy >/dev/null 2>&1 || true
  die "Could not reload/start the caddy service; the previous Caddy config was restored."
fi
if command -v systemctl >/dev/null 2>&1; then
  active=0
  for _ in $(seq 1 10); do
    if systemctl is-active --quiet caddy; then
      active=1
      break
    fi
    sleep 1
  done
  if [[ "$active" -ne 1 ]]; then
    systemctl --no-pager status caddy || true
    rollback_caddy
    systemctl restart caddy >/dev/null 2>&1 || true
    die "The caddy service is not active after reload; the previous Caddy config was restored."
  fi
fi

if command -v getent >/dev/null 2>&1 && getent ahosts "$DOMAIN" >/dev/null 2>&1; then
  info "Waiting for HTTPS certificate for https://${DOMAIN}..."
  https_ok=0
  for _ in $(seq 1 20); do
    if curl -fsS --max-time 5 "https://${DOMAIN}/api/health" >/dev/null 2>&1; then
      https_ok=1
      break
    fi
    sleep 2
  done
  if [[ "$https_ok" -ne 1 ]]; then
    warn "HTTPS check failed for https://${DOMAIN}. Ensure its DNS A/AAAA records point to this server and TCP 80/443 are open; Caddy retries certificates automatically. Check: journalctl -u caddy -n 50"
  fi
else
  warn "DNS for ${DOMAIN} does not resolve yet. Point its A/AAAA record at this server and open TCP 80/443; Caddy will obtain the certificate automatically."
fi

if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
  warn "ufw is active: allow TCP 80/443 (ufw allow 80/tcp; ufw allow 443/tcp) if they are not already open."
fi

cat <<EOF

Au Outline is deployed at https://${DOMAIN}
  Local app:   http://127.0.0.1:${app_port}
  Version:     ${release_tag}
  Env file:    ${ENV_FILE} (mode 600; edit AU_OUTLINE_SIGNUP etc., then rerun)
  Binary/web:  ${APP_DIR}
  Blob data:   ${DATA_DIR}/blobs
  Database:    PostgreSQL ${pg_db} (user ${pg_user})
  Caddy site:  ${SITE_FILE}
  Service:     systemctl status au-outline / journalctl -u au-outline -f
  Admin user:  sudo bash -c 'set -a; source ${ENV_FILE}; set +a; ${APP_DIR}/au-outline-sync user add <name>'
  Superadmin:  sudo bash -c 'set -a; source ${ENV_FILE}; set +a; ${APP_DIR}/au-outline-sync user role <name> superadmin'
  Re-deploy:   cd ${ROOT_DIR} && sudo bash deploy/deploy.sh ${DOMAIN}

Other Caddy sites on this server were left untouched. Back up PostgreSQL (pg_dump -Fc)
and ${DATA_DIR}/blobs together before upgrades.
EOF
