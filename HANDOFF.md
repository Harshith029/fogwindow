# HANDOFF: FogWindow (Winter Hacks 2026)

_Last updated: 20 Dec 2026, ~23:15 IST. Submission closes **23:59 IST tonight**._

## What this is

**FogWindow** tells drivers and commuters in North India's winter fog belt when to leave so they don't drive into dense fog. It checks forecast fog at every ~20 km of the route at the hour the driver reaches it, scores every departure in a flexible window, and recommends the safest one. See `README.md` for the full pitch.

- **Live:** https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com (stack `fogwindow`, ap-south-1)
- **Repo:** https://github.com/Harshith029/fogwindow (public, branch `main`)

## Status

| Item | State |
|---|---|
| Fog engine (`backend/src/fog.mjs`) | Done, 9 unit tests |
| Input validation (`validate.mjs`) | Done, 3 tests; `flex` now accepts plain digits only |
| Lambda handler (`index.mjs`) | Done, 7 handler tests (CSP, static types, path traversal, health, 400/502/500) |
| All tests | `cd backend && npm test`: **19/19 pass**, no network needed |
| Web app redesign | Done: LED dot-matrix design (Doto, Geist, Geist Mono), ES modules (`app/dom/fx/chart/map.js`), no inline code |
| Security headers | Strict CSP (no `unsafe-inline`), HSTS, permissions policy, nosniff; checked live with zero console violations |
| AWS deployment | **Live**, redeployed 23:09 IST; three demo replays pre-warmed in DynamoDB (about 0.1 s each) |
| Checked in a browser | Desktop 1280, tablet 700 and phone 375 widths: no horizontal overflow, fonts and map load |
| GitHub repo | **Pushed** (`b9d640f` plus the docs commit) |
| Demo video | **Not recorded**: script in `docs/DEMO_SCRIPT.md` |
| Form submission | **Not submitted**: text in `docs/SUBMISSION.md` |

## Do these next, in order

1. **Record the demo video** (under 3 minutes) with `docs/DEMO_SCRIPT.md`. Open the live URL, click "Replay this morning" on Delhi → Lucknow, scroll through the verdict, strip, chart and map, then show the Noida → Gurugram commute. Upload to YouTube (unlisted) or Google Drive (anyone with link).
2. **Submit** the form before 23:59 IST: repo link, the writeup from `docs/SUBMISSION.md`, the video link.
3. **Student verification** on AWS Builder Center is mandatory (can be done after submitting).

To redeploy after a change: `bash scripts/deploy.sh` (needs a live `aws login` session). It bundles every `web/*.html|css|js` file into the Lambda. Bump `?v=` in `web/index.html` when CSS or JS changes, so browsers drop the cached copy.

## Prompt for another Claude account (copy-paste)

> You are taking over a hackathon project in `C:\Users\harsh\OneDrive\Desktop\AWS` (FogWindow, Winter Hacks 2026, deadline 23:59 IST on 20 Dec 2026). It is deployed (https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com) and pushed (https://github.com/Harshith029/fogwindow). Read `HANDOFF.md`, `README.md` and `docs/DEMO_SCRIPT.md` first. Your job: help the owner record and submit the demo video, and fix only real bugs they report. Before any change, run `cd backend && npm test` (19 tests) and check the page with `node scripts/dev-server.mjs` (http://127.0.0.1:8787). Keep the page free of inline scripts and `style=""` attributes (the CSP blocks them). Do not create AWS resources beyond `template.yaml`, and do not buy anything. Commit with conventional messages and keep `HANDOFF.md` updated.

## For the Codex review

Please review, most important first:
1. `backend/src/fog.mjs`: trip simulation and departure ranking (time at each stretch, fog slowdown, tie-break, horizon/past filtering).
2. `backend/src/index.mjs` + `validate.mjs`: static file allow-list (path traversal), CSP and headers, the 400/502/500 envelope, no internals to clients.
3. `backend/src/sources.mjs` + `cache.mjs`: timeout budget (24.5 s worst case in a 29 s Lambda), one retry, every upstream failure as `UpstreamError`, DynamoDB client with 1.5 s timeouts that never fails a request.
4. `web/app.js`, `dom.js`: no `innerHTML` anywhere; API text enters the DOM as text nodes; requests are cancelled with `AbortController` so the newest one wins.
5. `web/chart.js`: canvas sized from its container; base layer cached offscreen; one `Path2D` per fog level.
6. `template.yaml`: least-privilege IAM (GetItem/PutItem on one table), API throttling, DynamoDB TTL + SSE.

Known limits are listed in `README.md` under "Limits, honestly".

## Facts to double-check before quoting

The writeup quotes only headlines that are linked. Crash and death counts (MoRTH "foggy and misty" figures, the Dec 2025 Yamuna Expressway toll) could not be verified from the source pages, so they are deliberately left out. If you can open MoRTH's *Road Accidents in India* report and confirm the "Foggy and Misty" row, it can be added with a page reference.

## Costs

All usage is pay-per-request and tiny: Lambda (free tier), HTTP API (throttled at 10 req/s), DynamoDB on-demand with TTL, one private S3 bucket. To remove everything: `aws cloudformation delete-stack --stack-name fogwindow`, then empty and delete the `fogwindow-artifacts-*` bucket.
