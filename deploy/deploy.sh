#!/usr/bin/env bash
# One-click Ubuntu/Debian VPS deployment:
#   Docker Compose (Postgres + app on loopback) + host Caddy HTTPS for one domain.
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

usage() {
  cat <<'EOF'
Usage: sudo bash deploy/deploy.sh [domain]

Deploys Au Outline on an Ubuntu/Debian VPS with Docker Compose and host Caddy:
  - prompts for the domain when omitted
  - installs Docker and Caddy when missing (apt-based systems)
  - writes/updates .env (random Postgres password, free loopback app port)
  - starts Postgres + the app bound to 127.0.0.1
  - adds one Caddy site block and imports it into the existing /etc/caddy/Caddyfile
  - reloads Caddy and checks HTTPS when DNS already resolves

Existing Caddy domains are preserved. If another process is listening on 80/443,
the script exits without stopping it; put both services behind Caddy (or free the
ports) first. Point the domain's A/AAAA record at this VPS and allow TCP 80/443.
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
    if [[ -n "${AU_OUTLINE_CADDYFILE:-}" ]]; then
      preserved_env+=(AU_OUTLINE_CADDYFILE="$AU_OUTLINE_CADDYFILE")
    fi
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

[[ -f "$ROOT_DIR/compose.yaml" && -f "$ROOT_DIR/.env.example" ]] \
  || die "Run this script from the Au Outline repository (compose.yaml/.env.example not found)."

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
    || die "curl is missing and apt-get is unavailable; install curl, Docker Compose and Caddy, then rerun."
  info "Installing curl prerequisites..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y curl ca-certificates
}

ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    ensure_curl
    command -v apt-get >/dev/null 2>&1 \
      || die "Docker is missing and apt-get is unavailable; install Docker + Compose plugin, then rerun."
    info "Installing Docker Engine..."
    local installer
    installer="$(mktemp)"
    curl -fsSL https://get.docker.com -o "$installer"
    sh "$installer"
    rm -f "$installer"
  fi

  if ! docker compose version >/dev/null 2>&1; then
    ensure_curl
    command -v apt-get >/dev/null 2>&1 \
      || die "Docker Compose plugin is missing and apt-get is unavailable."
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -y
    installed_compose=0
    # get.docker.com adds Docker's own repo where supported; newer Ubuntu releases
    # without that repo ship Compose as docker-compose-v2 in the distro repo.
    for pkg in docker-compose-plugin docker-compose-v2 docker-compose; do
      if apt-cache show "$pkg" >/dev/null 2>&1; then
        info "Installing Docker Compose ($pkg)..."
        if apt-get install -y "$pkg" && docker compose version >/dev/null 2>&1; then
          installed_compose=1
          break
        fi
      fi
    done
    if [[ "$installed_compose" -ne 1 ]]; then
      die "Could not install a working Docker Compose plugin via apt (tried docker-compose-plugin, docker-compose-v2, docker-compose). Install Compose manually and rerun."
    fi
  fi

  if command -v systemctl >/dev/null 2>&1; then
    systemctl enable --now docker >/dev/null 2>&1 || true
  fi
  docker info >/dev/null 2>&1 \
    || die "Docker daemon is not running. Start it (sudo systemctl start docker) and rerun."
}

ensure_caddy() {
  if command -v caddy >/dev/null 2>&1; then
    return 0
  fi
  ensure_curl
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

if [[ -z "$(env_get POSTGRES_USER)" ]]; then env_set POSTGRES_USER "au_outline"; fi
if [[ -z "$(env_get POSTGRES_DB)" ]]; then env_set POSTGRES_DB "au_outline"; fi
if [[ -z "$(env_get AU_OUTLINE_SIGNUP)" ]]; then env_set AU_OUTLINE_SIGNUP "open"; fi
if [[ -z "$(env_get AU_OUTLINE_QUOTA_BYTES)" ]]; then env_set AU_OUTLINE_QUOTA_BYTES "1073741824"; fi
if [[ -z "$(env_get AU_OUTLINE_TOMBSTONE_DAYS)" ]]; then env_set AU_OUTLINE_TOMBSTONE_DAYS "30"; fi
env_set APP_PORT "$app_port"
env_set AU_OUTLINE_PUBLIC_URL "https://${DOMAIN}"
env_set AU_OUTLINE_TRUST_PROXY "1"
env_set AU_OUTLINE_DOMAIN "$DOMAIN"
chmod 600 "$ENV_FILE"

ensure_curl
ensure_docker
ensure_caddy

info "Starting Postgres and Au Outline on 127.0.0.1:${app_port}..."
(
  cd "$ROOT_DIR"
  docker compose up -d --build db app
)

info "Waiting for the app health check..."
healthy=0
for _ in $(seq 1 60); do
  if [[ "$(curl -fsS --max-time 2 "http://127.0.0.1:${app_port}/api/health" 2>/dev/null || true)" == *'"ok":true'* ]]; then
    healthy=1
    break
  fi
  sleep 1
done
if [[ "$healthy" -ne 1 ]]; then
  (cd "$ROOT_DIR" && docker compose logs --tail=80 app) || true
  die "The app did not become healthy on 127.0.0.1:${app_port}. Check the logs above, then rerun."
fi

# Configure host Caddy without touching any other site blocks.
backup_dir="$(mktemp -d)"
cleanup_backup() { rm -rf -- "$backup_dir"; }
trap cleanup_backup EXIT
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
  Env file:    ${ENV_FILE} (mode 600)
  Caddy site:  ${SITE_FILE}
  Sign-up:     $(env_get AU_OUTLINE_SIGNUP) (edit AU_OUTLINE_SIGNUP in .env, then rerun this script)
  Logs:        cd ${ROOT_DIR} && docker compose logs -f app
  Admin user:  cd ${ROOT_DIR} && docker compose exec app au-outline-sync user add <name>
  Re-deploy:   cd ${ROOT_DIR} && sudo bash deploy/deploy.sh ${DOMAIN}

Other Caddy sites on this server were left untouched. Back up the pg-data and blob-data volumes together.
EOF
