# HANDOFF: FogWindow (Winter Hacks 2026)

_Last updated: 20 Dec 2026, ~22:25 IST. Submission closes **23:59 IST tonight**._

## What this is

**FogWindow** tells winter highway drivers in North India when to leave so they don't drive into dense fog. It checks forecast fog at every ~20 km of the route at the hour the driver reaches it, scores every departure in a flexible window, and recommends the safest one. See `README.md` for the full pitch.

## Status

| Item | State |
|---|---|
| Fog engine (`backend/src/fog.mjs`) | Done, 9 unit tests pass |
| Input validation | Done, 3 tests pass (`cd backend && npm test` → 12/12) |
| Lambda handler + API + static hosting | Done, tested locally against live data |
| Web app (verdict, departure bars, fog chart, map) | Done, checked in a browser (replay + live) |
| AWS deployment | **Live** at https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com (stack `fogwindow`, ap-south-1); smoke-tested, demo routes cached |
| Code review (ecc code-reviewer) | No critical/high issues; all 4 medium findings fixed (timeouts + one retry, same-place guard, Leaflet tooltips as text, `Object.hasOwn`) |
| README, demo script, submission text | Done (`README.md`, `docs/`) |
| GitHub repo | **Not created**: needs the owner's OK to publish |
| Demo video | **Not recorded**: script in `docs/DEMO_SCRIPT.md` |

## Do these next, in order

1. **Deploy** (about 3 minutes):
   ```bash
   aws login                 # the owner signs in in the browser
   bash scripts/deploy.sh    # prints "FogWindow is live: https://....execute-api.ap-south-1.amazonaws.com"
   ```
   Put that URL in `DEPLOYMENT.md` and at the top of `README.md`.
   Smoke test: open `<URL>/api/health`, then `<URL>/?from=Delhi&to=Lucknow&day=tomorrow&leave=05:00&flex=6&mode=replay&replayDate=2025-12-29`.
2. **Publish the repo** (only with the owner's OK):
   ```bash
   gh repo create Harshith029/fogwindow --public --source . --remote origin --push
   ```
3. **Record the demo video** (under 3 minutes) with `docs/DEMO_SCRIPT.md`. Upload it to YouTube (unlisted) or Google Drive (anyone with link).
4. **Submit** the form before 23:59 IST: repo link, the writeup from `docs/SUBMISSION.md`, the video link.
5. **Student verification** on AWS Builder Center is mandatory (can be done after submitting).

## Prompt for another Claude account (copy-paste)

> You are taking over a hackathon project in `C:\Users\harsh\OneDrive\Desktop\AWS` (FogWindow, Winter Hacks 2026, deadline 23:59 IST on 20 Dec 2026). Read `HANDOFF.md`, `README.md` and `docs/DEMO_SCRIPT.md` first. The code works locally (`node scripts/dev-server.mjs`, tests: `cd backend && npm test`). Your job, in order: (1) if `aws sts get-caller-identity` works, run `bash scripts/deploy.sh` and record the URL in `DEPLOYMENT.md` and `README.md`, then smoke-test `/api/health` and a replay plan; (2) ask the owner before creating the public GitHub repo, then push; (3) help the owner record the video from the script. Do not change the fog maths without running the tests. Do not create AWS resources beyond `template.yaml`, and do not buy anything. Keep `HANDOFF.md` updated with what you did.

## For the Codex review

Please review, most important first:
1. `backend/src/fog.mjs`: trip simulation and departure ranking (time at each stretch, fog slowdown, tie-break, horizon/past filtering).
2. `backend/src/validate.mjs` + `backend/src/index.mjs`: input validation, static file allow-list (path traversal), error envelope, no stack traces to clients.
3. `web/app.js`: no `innerHTML` with API data (DOM is built with `textContent`); Leaflet tooltips use our own strings only.
4. `template.yaml`: least-privilege IAM (GetItem/PutItem on one table), API throttling, DynamoDB TTL + SSE.
5. `backend/src/sources.mjs`: timeouts on every outside call, OSRM fallback, Open-Meteo multi-location parsing.

Known limits are listed in `README.md` under "Limits, honestly".

## Facts to double-check before quoting

The writeup quotes only headlines that are linked. Crash and death counts (MoRTH "foggy and misty" figures, the Dec 2025 Yamuna Expressway toll) could not be verified from the source pages, so they are deliberately left out. If you can open MoRTH's *Road Accidents in India* report and confirm the "Foggy and Misty" row, it can be added with a page reference.

## Costs

All usage is pay-per-request and tiny: Lambda (free tier), HTTP API (throttled at 10 req/s), DynamoDB on-demand with TTL, one private S3 bucket. To remove everything: `aws cloudformation delete-stack --stack-name fogwindow`, then empty and delete the `fogwindow-artifacts-*` bucket.
