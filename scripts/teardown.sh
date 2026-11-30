#!/usr/bin/env bash
# Take the birthday page down: stop/disable nginx, remove the site, the nginx
# configs and the firewall rule for port 80. Packages and the SSH rule stay.
# Run as root:  ./scripts/teardown.sh
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_root

log "Stopping and disabling nginx"
if has_systemd; then
  systemctl disable --now nginx >/dev/null 2>&1 || true
elif [[ -f /run/nginx.pid ]]; then
  nginx -s stop 2>/dev/null || true
fi

log "Stopping and removing the admin console"
remove_admin_service

log "Removing site and nginx configs"
rm -rf "$WEB_ROOT" "${WEB_ROOT}.new" "${WEB_ROOT}.old" "$PREVIEW_ROOT"
rm -f /etc/nginx/sites-enabled/birthday /etc/nginx/sites-available/birthday /etc/nginx/conf.d/birthday-http.conf

log "Removing firewall rule"
remove_firewall_rule

log "Done. Remember to disable or delete the proxy host in Nginx Proxy Manager."
log "Kept: config, uploads, designs, history and admin password in $STATE_DIR (delete with: rm -rf $STATE_DIR; userdel $SERVICE_USER; rm -f $REPO_DIR/site.env $REPO_DIR/letter.txt)"
