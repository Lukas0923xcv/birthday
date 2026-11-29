#!/usr/bin/env bash
# Full, idempotent setup of the birthday page on a Debian 13 LXC.
# Run as root from the repo checkout:  ./scripts/install.sh
#
# Testing-only switch: BIRTHDAY_SKIP_FIREWALL=1 skips the firewall step.
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_root
# The config lives in STATE_DIR (/var/lib/birthday) so the admin console can
# edit it; on the first run it is moved there from the repo.
migrate_config_to_state
load_config   # fail early on a bad site.env, before touching the system

if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  [[ "${ID:-}" == "debian" && "${VERSION_ID:-}" == "13" ]] || warn "Expected Debian 13, found ${PRETTY_NAME:-unknown}. Continuing."
fi

export DEBIAN_FRONTEND=noninteractive

# --- Packages ---------------------------------------------------------------
log "Installing packages"
apt-get update -q
apt-get install -y -q sudo nginx ufw unattended-upgrades librsvg2-bin curl imagemagick python3

# --- Unattended upgrades ----------------------------------------------------
log "Enabling unattended-upgrades"
echo 'unattended-upgrades unattended-upgrades/enable_auto_updates boolean true' | debconf-set-selections
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null 2>&1 || true
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'APT'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
APT
if has_systemd; then
  systemctl enable --now unattended-upgrades >/dev/null 2>&1 || warn "Could not enable unattended-upgrades.service"
  systemctl enable --now apt-daily.timer apt-daily-upgrade.timer >/dev/null 2>&1 || true
fi

# --- nginx configuration ----------------------------------------------------
log "Installing nginx configuration"
rm -f /etc/nginx/sites-enabled/default
# __NPM_IP__ in the templates becomes NPM_IP from site.env.
install_nginx_conf() {
  sed "s/__NPM_IP__/$NPM_IP/g" "$1" > "$2.tmp"
  chown root:root "$2.tmp" && chmod 644 "$2.tmp" && mv "$2.tmp" "$2"
}
install_nginx_conf "$REPO_DIR/deploy/nginx/birthday-http.conf" /etc/nginx/conf.d/birthday-http.conf
install_nginx_conf "$REPO_DIR/deploy/nginx/birthday" /etc/nginx/sites-available/birthday
ln -sfn /etc/nginx/sites-available/birthday /etc/nginx/sites-enabled/birthday
ensure_server_tokens_off

# --- Service user and state ------------------------------------------------
ensure_service_user
ensure_setup_code
fix_state_perms
ensure_preview_root

# --- Site -------------------------------------------------------------------
log "Building and deploying the site"
deploy_site
fix_state_perms   # ensure_secret may have touched site.env

# --- Firewall ---------------------------------------------------------------
FIREWALL_OK=1
if [[ "${BIRTHDAY_SKIP_FIREWALL:-0}" == "1" ]]; then
  warn "BIRTHDAY_SKIP_FIREWALL=1: firewall step skipped"
elif ! setup_firewall; then
  FIREWALL_OK=0
fi

# --- Start ------------------------------------------------------------------
log "Testing and reloading nginx"
nginx_reload

# --- Admin console ----------------------------------------------------------
install_admin_service

check_title
print_admin_info

if [[ $FIREWALL_OK -ne 1 ]]; then
  die "Site is up, but NEITHER ufw NOR nftables could be configured. Fix the firewall (see README) before exposing this container."
fi

log "Done. Point the NPM proxy host at http://$(hostname -I 2>/dev/null | awk '{print $1}'):80 for https://$DOMAIN"
