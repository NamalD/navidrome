#!/usr/bin/env bash
# Scans tracked files for accidental secrets, credentials, or personal hosting details.
# Runs in CI (.github/workflows/fork-deploy.yml) and can be wired into .git/hooks/pre-commit.
set -euo pipefail

fail=0

report() {
  echo "PRIVACY CHECK FAILED: $1" >&2
  fail=1
}

# 1. Disallow tracked secret/env files (except test fixtures and *.env.example).
secret_files=$(git ls-files | grep -E '(^|/)\.env($|\.)|\.env$|navidrome-password$|\.(key|pem)$' | grep -vE '(\.env\.example$|^server/testdata/)' || true)
if [ -n "$secret_files" ]; then
  report "sensitive file tracked in git:"
  echo "$secret_files" >&2
fi

# 2. Disallow common API token / private key / cookie patterns in tracked files.
secret_hits=$(git grep -nI -E '(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|sp_dc=[^[:space:]"'"'"']{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)' -- ':!server/testdata/' ':!scripts/check-privacy.sh' || true)
if [ -n "$secret_hits" ]; then
  report "possible secret or private key in tracked files:"
  echo "$secret_hits" >&2
fi

# 3. Disallow hardcoded SSH usernames or environment URLs in fork workflow.
if [ -f .github/workflows/fork-deploy.yml ]; then
  ssh_user_hits=$(grep -nE 'ssh[[:space:]].*["'"'"' ][a-zA-Z0-9._-]+@\$' .github/workflows/fork-deploy.yml || true)
  if [ -n "$ssh_user_hits" ]; then
    report "hardcoded SSH username in .github/workflows/fork-deploy.yml (use vars.VPS_USER):"
    echo "$ssh_user_hits" >&2
  fi
  env_url_hits=$(grep -nE '^[[:space:]]*url:[[:space:]]*https?://' .github/workflows/fork-deploy.yml || true)
  if [ -n "$env_url_hits" ]; then
    report "hardcoded deployment URL in .github/workflows/fork-deploy.yml:"
    echo "$env_url_hits" >&2
  fi
fi

# 4. Disallow personal email addresses in fork docs/contrib/workflow.
fork_email_hits=$(git grep -nI -E '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' -- FORK.md contrib/antra-downloader/ contrib/djanalysis/ contrib/nowplaylist/ contrib/replaygain/ .github/workflows/fork-deploy.yml \
  | grep -vE '(example\.(com|org)|users\.noreply\.github\.com|actions/|docker/|@v[0-9]|"[^"]*\$)' || true)
if [ -n "$fork_email_hits" ]; then
  report "email address found in fork docs/config:"
  echo "$fork_email_hits" >&2
fi

# 5. Optional local personal denylist (kept outside git, e.g. ~/.config/navidrome-privacy-deny.txt).
deny_file="${PRIVACY_DENY_FILE:-$HOME/.config/navidrome-privacy-deny.txt}"
if [ -f "$deny_file" ]; then
  while IFS= read -r pattern; do
    [ -z "$pattern" ] && continue
    [[ "$pattern" =~ ^# ]] && continue
    hits=$(git grep -nIF "$pattern" -- ':!scripts/check-privacy.sh' || true)
    if [ -n "$hits" ]; then
      report "matched local privacy denylist entry:"
      echo "$hits" >&2
    fi
  done < "$deny_file"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi

echo "Privacy and secrets check passed."
