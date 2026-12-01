#!/usr/bin/env bash
# One-time deploy of the report Worker. Needs:
#   CLOUDFLARE_ACCOUNT_ID (Cloudflare account id; wrangler needs it with a custom token)
#   CLOUDFLARE_API_TOKEN  (Cloudflare token with "Edit Cloudflare Workers" + Workers KV Storage: Edit)
#   GH_TOKEN_ISSUES       (GitHub fine-grained token: ONLY vvvseva3-maker/ascent-roblox, Issues: Read and write)
set -euo pipefail
cd "$(dirname "$0")"
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"; : "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}"; : "${GH_TOKEN_ISSUES:?set GH_TOKEN_ISSUES}"
if ! grep -q '^\[\[kv_namespaces\]\]' wrangler.toml; then
  id=$(npx --yes wrangler@3 kv:namespace create RL 2>&1 | grep -oE '[0-9a-f]{32}' | head -1)
  [ -n "$id" ] || { echo "could not create KV namespace"; exit 1; }
  printf '\n[[kv_namespaces]]\nbinding = "RL"\nid = "%s"\n' "$id" >> wrangler.toml
fi
printf '%s' "$GH_TOKEN_ISSUES" | npx --yes wrangler@3 secret put GH_TOKEN
npx --yes wrangler@3 deploy
