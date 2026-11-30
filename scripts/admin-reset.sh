#!/usr/bin/env bash
# Forgot the admin password? This deletes it, logs everyone out and prints a
# new setup code. Then open https://DOMAIN/admin/ and set a new password.
# Run as root:  ./scripts/admin-reset.sh
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_root
load_config
# Done by the admin service itself (as the service user): deletes the password,
# creates a new setup code. The restart below drops all sessions; without
# systemd they are dropped when the new password is set.
as_service python3 -I "$REPO_DIR/admin/server.py" --reset-password >/dev/null || die "Could not reset the password."
if has_systemd; then
  systemctl restart birthday-admin
fi
print_admin_info
