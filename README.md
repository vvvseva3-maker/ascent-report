# ASCENT Report

Public form for bugs and ideas: `docs/` is the site (GitHub Pages), `worker/` is a Cloudflare Worker that turns a form post into a GitHub Issue in the game repo (labels `bug` or `idea`, plus `from-web`). The GitHub token lives only in the Worker secret `GH_TOKEN`.

- Spam guards: allowed origin check, hidden honeypot field, minimum fill time, 4 reports per IP per hour, 150 per day, text defused (no mentions, code fences, HTML comments, images).
- Tests: `node test/worker.test.mjs`
- Deploy once: `worker/deploy.sh` (see the variables at the top), then put the Worker address into `docs/config.js`.
