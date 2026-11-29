#!/usr/bin/env bash
# Build the site and deploy it to $WEB_ROOT, without root and without touching
# nginx. Used by the admin console (runs as the service user); also fine as root.
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

deploy_site
