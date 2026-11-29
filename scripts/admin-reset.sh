#!/usr/bin/env bash
# Forgot the admin password? This deletes it, logs everyone out and prints a
# new setup code. Then open https://DOMAIN/admin/ and set a new password.
# Run as root:  ./scripts/admin-reset.sh
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_root
rm -f "$STATE_DIR/admin/auth.json" "$STATE_DIR/admin/setup-code"
ensure_setup_code
if has_systemd; then
  systemctl restart birthday-admin   # drops all sessions
fi
print_admin_info
