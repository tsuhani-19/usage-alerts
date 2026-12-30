#!/bin/bash
# Connects Usage Alerts to a Discord channel. The link is checked with Discord
# before it is saved, and is never shown on screen.
# Run:  bash connect-discord.sh
read -rsp "Paste the Discord webhook link once, then press Enter: " pasted
echo
# Keeps only the link itself, even if it was pasted twice or with other text.
link=$(printf '%s' "$pasted" | grep -oE 'https://(ptb\.|canary\.)?discord(app)?\.com/api/webhooks/[0-9]+/[A-Za-z0-9_-]{68}' | head -n 1)
if [ -z "$link" ]; then
  echo "Not saved: that isn't a complete Discord webhook link (${#pasted} characters; a full one has about 120)."
  echo "In Discord, open the webhook, click Copy Webhook URL, and try again."
  exit 1
fi
code=$(printf 'url = "%s"\n' "$link" | curl -s -o /dev/null -w '%{http_code}' -m 15 -K -)
case "$code" in
  200) ;;
  401) echo "Not saved: Discord says part of this link is wrong. Copy it again from the webhook."; exit 1 ;;
  404) echo "Not saved: this webhook was deleted. Make a new one and copy its link."; exit 1 ;;
  000) echo "Not saved: couldn't reach Discord. Check your internet connection."; exit 1 ;;
  *) echo "Not saved: Discord answered with code $code. Try again in a minute."; exit 1 ;;
esac
echo "Discord accepted the link. Saving it..."
printf '{"group_link":"%s"}' "$link" | claude plugin configure usage-alerts@usage-alerts --values-stdin || exit 1
echo "Next: restart Claude Code, then run /usage-alerts test"
