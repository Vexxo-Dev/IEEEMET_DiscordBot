#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
env_file="$script_dir/.env"

keys=(
  DISCORD_TOKEN
  DISCORD_GUILD_ID
  ADMIN_USER_IDS
  BOT_DRY_RUN
  CREATE_DELAY_MS
  PLAN_TTL_MS
  DATA_DIR
  SITE_URL
  BOT_API_KEY
)
prompts=(
  "Discord bot token"
  "Discord server ID"
  "Admin user IDs (comma-separated)"
  "Dry run (true/false)"
  "Create delay in milliseconds"
  "Plan lifetime in milliseconds"
  "Persistent data directory"
  "Website URL (Phase 3)"
  "Bot API key (Phase 3)"
)

declare -a values=()
declare -a changed=()
has_changes=0

for i in "${!keys[@]}"; do
  key="${keys[$i]}"
  if [[ "$key" == "DISCORD_TOKEN" || "$key" == "BOT_API_KEY" ]]; then
    read -r -s -p "${prompts[$i]} (blank keeps current/skips): " value
    printf '\n'
  else
    read -r -p "${prompts[$i]} (blank keeps current/skips): " value
  fi

  values[$i]="$value"
  if [[ -n "$value" ]]; then
    changed[$i]=1
    has_changes=1
  else
    changed[$i]=0
  fi
done

quote_dotenv() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '"%s"' "$value"
}

if (( has_changes )); then
  tmp_file="$(mktemp "${env_file}.tmp.XXXXXX")"
  trap 'rm -f -- "$tmp_file"' EXIT
  declare -A updated=()

  if [[ -f "$env_file" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      replaced=0
      for i in "${!keys[@]}"; do
        key="${keys[$i]}"
        if [[ "${changed[$i]}" == "1" && "$line" == "$key="* ]]; then
          printf '%s=%s\n' "$key" "$(quote_dotenv "${values[$i]}")" >> "$tmp_file"
          updated["$key"]=1
          replaced=1
          break
        fi
      done
      if (( ! replaced )); then
        printf '%s\n' "$line" >> "$tmp_file"
      fi
    done < "$env_file"
  fi

  for i in "${!keys[@]}"; do
    if [[ "${changed[$i]}" == "1" ]]; then
      key="${keys[$i]}"
      if [[ -z "${updated[$key]:-}" ]]; then
        printf '%s=%s\n' "$key" "$(quote_dotenv "${values[$i]}")" >> "$tmp_file"
      fi
    fi
  done

  chmod 600 "$tmp_file"
  mv -- "$tmp_file" "$env_file"
  trap - EXIT
  printf 'Updated bot/.env. Entered values are hidden.\n'
else
  printf 'No values entered; bot/.env is unchanged.\n'
fi

cd "$script_dir"
npm start
