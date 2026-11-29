#!/usr/bin/env bash
# Rebuild and re-copy the site after editing site.env (or the site/ files).
# Sets a new cache-busting version, so browsers fetch the new app.js/style.css.
# Run as root:  ./scripts/update-site.sh
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_root
deploy_site
fix_state_perms
check_title
