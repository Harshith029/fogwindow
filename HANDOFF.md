# HANDOFF: FogWindow (Winter Hacks 2026)

_Last updated: 21 Dec 2026, ~08:50 IST. The form was submitted on 20 Dec; edits to that same entry close at **10:00 IST on 21 Dec 2026**._

## What this is

**FogWindow** tells drivers and commuters in North India's winter fog belt when to leave so they don't drive into dense fog. It checks forecast fog at every ~20 km of the route at the hour the driver reaches it, scores every departure in a flexible window, and recommends the one with the least forecast fog, or the least foggy one that still meets an arrive-by time. See `README.md` for the full pitch.

- **Live:** https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com (stack `fogwindow`, ap-south-1)
- **Repo:** https://github.com/Harshith029/fogwindow (public, branch `main`)

## Status

| Item | State |
|---|---|
| Fog engine (`backend/src/fog.mjs`) | Done, 9 unit tests |
| Input validation (`validate.mjs`) | Done, 3 tests; `flex` now accepts plain digits only |
| Lambda handler (`index.mjs`) | Done, 7 handler tests (CSP, static types, path traversal, health, 400/502/500) |
| Engine upgrade (21 Dec, commit `ae7fef5` and fixes after it) | Arrive-by time with buffer, fog km by level, a per-stretch fog timeline, 7 what-if checks, check-point km scaled to the road distance. Ranking: dense km, exposure, closeness to the plan, earlier arrival, earlier departure |
| Decision upgrade (21 Dec, 08:10 IST) | What-ifs for **every** start (`scenarios.mjs`), a "more time to spare" alternative (`margin.mjs`: on time in at least 5 of 7, more than the recommendation, at least 10 more minutes in hand), cards that open the exact drive, links that keep the date and the selected start in the URL fragment (`web/link.js`), one rounding rule for arrivals (always up to the next minute), slider labels that never overlap |
| Two starts side by side (21 Dec, 09:14 IST) | When a deadline has a distinct start with more time to spare (`marginOption`), the verdict asks "Less fog or more time to spare?" and shows both starts with equal weight: departure, arrival, dense fog, minutes to spare and how many of the 7 tested scenarios meet the deadline, each with its own View button, then one trade-off sentence built from their numbers. Every other case keeps the single answer. Front end only (`web/views.js`, `app.js`, `styles.css`); no API, ranking or backend change |
| All tests | `cd backend && npm test`: **115/115 pass**, no network needed (engine, 4,000 random forecasts, and the web model and links). `node scripts/browser-flows.cjs`: **326/326 pass** offline: every start, card, link and archived example, both starts side by side (each value against the API, equal size, both buttons, no extra request, buffers 15/30/60), 11 widths, reduced motion |
| Web app redesign | Done: LED dot-matrix design (Doto, Geist, Geist Mono), ES modules (`app/dom/fx/chart/map.js`), no inline code |
| Security headers | Strict CSP (no `unsafe-inline`), HSTS, permissions policy, nosniff; checked live with zero console violations |
| AWS deployment | **Live: two starts side by side**, deployed 09:14 IST on 21 Dec (commit `9e64b31`, assets `?v=10`). All 12 page files served live equal the ones in `web/`. On the live site `browser-check.cjs` passed 106/106, and `browser-flows.cjs` passed 130 checks with none failing (answer, starts, cards, slider, examples, links). The fast link run stopped twice on page-load timeouts at different cases; those cases passed 20/20 run one at a time. Targeted live checks passed 40/40: the main example, buffers 15/30/60, the impossible deadline, no deadline, live Delhi–Jaipur and Delhi–Agra, three shared drives in a fresh phone browser, all 8 route presets, keyboard, refresh, a route change and 0/1/7 on-time counts. Roll back to `21a71b9` (the 08:12 release, `?v=9`) as `DEPLOYMENT.md` shows |
| Evaluation | `docs/EVALUATION.md`: 8 routes × 10 archived winter mornings, 2,000 departures. The pick cut dense-fog km by 98% against the planned start (6,222 → 126 km), arriving a median 2 h 51 min later. Archived model data, not observed fog |
| Checked in a browser | Live site at 11 widths from 320 to 1440 px, normal and reduced motion: no sideways scrolling, no console errors, fonts and map load. Known and cosmetic: on phones the hourly bars are a little wider than the half-hour ones, because their time label widens them (`.bar` in `web/styles.css`). The previous release has it too |
| Review of the decision upgrade (ecc code-reviewer, 21 Dec) | No critical or high findings. Both medium findings fixed and tested: a drive with part of its forecast missing now says "arrival unknown" instead of a guess, and a link with an unsupported buffer, flexibility or day is refused with a message instead of being planned with other values |
| Earlier frontend review (20 Dec, 23:20 IST) | **APPROVE**, no critical or high findings. Four low findings fixed, verified in the browser and deployed: a hand-edited link with an unsupported `flex` no longer fails (the form keeps its value); a superseded request can no longer flash a false error; a new plan stops an older chart animation; the strip centres the chosen bar. Left as is: focus stays on the button after a plan (the result is announced in the live region), and the map can be dragged on phones (not tested on a device) |
| GitHub repo | **Pushed**, `main` is current |
| Demo video | **New 2:50 cut rendered**, kept out of Git: `C:\Users\harsh\fogwindow-video\out\fogwindow-v3.mp4`, with the YouTube title, description and chapters in `youtube-upload.txt` beside it. It corrects three small mistakes in the opening of `fogwindow-v2.mp4` (kept as a backup) and shows the "more time to spare" option. Script and the source of every number: `docs/DEMO_SCRIPT.md`. **Not uploaded yet**: the submitted form still links the older video |
| Form submission | **Submitted on 20 Dec.** Updated text in `docs/SUBMISSION.md`. Edit the existing entry before 10:00 IST on 21 Dec; never create a second entry |

## Do these next, in order

1. **Upload the new film** `fogwindow-v3.mp4` to YouTube as Unlisted or Public (the rules ask for YouTube, under 3 minutes). Open the link in a private window, signed out, and check that it plays to the end. To re-record instead, follow `docs/DEMO_SCRIPT.md`, or paste **Prompt 2** below into another Claude account to be walked through it.
2. **Update the existing form entry** before 10:00 IST on 21 Dec: the new video link and the text from `docs/SUBMISSION.md`. Do not create a second entry, and keep the old video online until the new link is saved and plays signed out. The film shows arrivals one minute earlier than the live app (2:45 against 2:46 pm); the fog numbers match.
3. **Student verification** on AWS Builder Center is mandatory (can be done after submitting).

To redeploy after a change, ask the owner first, then run `bash scripts/deploy.sh 2>&1 | sed -E 's/[0-9]{12}/************/g'` (needs a live `aws login` session; the script prints the account ID, so it is masked). Check the release and roll back with the steps in `DEPLOYMENT.md`. It bundles every `web/*.html|css|js` file into the Lambda. When CSS or JS changes, bump `?v=` in `web/index.html` and in every module import (`grep -rn "?v=" web`), so browsers drop the cached copies.

## Prompt 1: read the folder and take over (copy-paste)

> You are taking over FogWindow, our Winter Hacks 2026 (WeMakeDevs × AWS) entry, in `C:\Users\harsh\OneDrive\Desktop\AWS`. The form is submitted; edits to that entry close at 10:00 IST on 21 Dec 2026. It is live at https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com and pushed to https://github.com/Harshith029/fogwindow (branch `main`).
>
> **Read the folder before doing anything, in this order:**
> 1. `HANDOFF.md`: status, what is left, review results
> 2. `README.md`: the problem, how it works, design choices, AWS architecture, real results
> 3. `docs/DEMO_SCRIPT.md` and `docs/SUBMISSION.md`: the video script and the writeup
> 4. Backend, `backend/src/`:
>    - `index.mjs`: routes, static files, security headers, error envelope
>    - `plan.mjs`: orchestration
>    - `fog.mjs`: fog maths
>    - `sources.mjs`: Open-Meteo and OSRM clients
>    - `cache.mjs`: DynamoDB cache
>    - `validate.mjs`: input validation
>    - `scenarios.mjs`, `margin.mjs`: the what-ifs, and the start with more time to spare
> 5. `backend/test/` (115 tests)
> 6. Frontend, `web/`:
>    - `index.html`, `styles.css`
>    - `app.js`: planner flow
>    - `dom.js`, `fx.js`
>    - `chart.js`: canvas fog chart
>    - `map.js`: Leaflet map
>    - `model.js`, `views.js`, `sim.js`: verdict wording, result panels, departure slider
>    - `link.js`: shareable links
> 7. `template.yaml` and `scripts/deploy.sh`
>
> **Rules:**
> - Run `cd backend && npm test` before and after any change.
> - Check the page with `node scripts/dev-server.mjs` (http://127.0.0.1:8787) at phone and desktop widths.
> - Keep the page free of inline scripts and `style=""` attributes; the Content Security Policy blocks them.
> - Bump `?v=` in `web/index.html` and in every module import whenever CSS or JS changes.
> - Deploy only with `bash scripts/deploy.sh`, on the existing `aws login` session.
> - Never create AWS resources outside `template.yaml`, and never buy anything.
> - Use conventional commits, and write what you did into `HANDOFF.md`.
>
> **Your job:** the decision upgrade is live and verified. Help the owner finish the video and the submission (Prompt 2 below), then fix only real bugs they report. Ask before any push or deploy.

## Prompt 2: make the demo video (copy-paste)

> You are helping me make the demo video for FogWindow, our Winter Hacks 2026 (WeMakeDevs × AWS) entry. Edits to our submitted form entry close at 10:00 IST on 21 Dec 2026, and the video must be under 3 minutes.
>
> **First read the project folder** `C:\Users\harsh\OneDrive\Desktop\AWS`:
> - `HANDOFF.md`: status and links
> - `README.md`: what FogWindow does, its design, the AWS architecture and the real results
> - `docs/DEMO_SCRIPT.md`: shot list and narration, timed to 2:50
> - `docs/SUBMISSION.md`: the writeup
>
> Do not change code or redeploy unless I ask. Live app: https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com. Repo: https://github.com/Harshith029/fogwindow.
>
> Then walk me through it:
> 1. **Set up.**
>    - Chrome at 100% zoom, window 1280×720 or larger, notifications off.
>    - Turn the OS "reduce motion" setting off; it switches off the animations.
>    - Tab 1: the live app.
>    - Tab 2: the AWS Console on CloudFormation stack `fogwindow` (ap-south-1), then its Lambda function and DynamoDB table.
>    - Keep the account ID, ARNs and keys off screen.
> 2. **Record** with Windows Snipping Tool (Win+Shift+R, microphone on) or OBS Studio, at 1080p and 30 fps.
> 3. **Follow `docs/DEMO_SCRIPT.md` shot by shot.** Every number I say must be on screen:
>    - The Delhi → Lucknow replay shows "Leave at 10:30 am instead of 5:00 am" and 254 km less dense fog.
>    - For Noida → Gurugram, use the "Real nights" card, which sets 7:00. Not the route chip.
>    - For the live forecast, read the numbers as they appear; they change every hour.
>    - The three replays are cached and answer in about 0.1 s.
> 4. **Keep it under 3:00**, aiming for 2:45. If it runs long, trim the live-forecast part first.
> 5. **Upload** to YouTube as Unlisted, or to Google Drive with "Anyone with the link".
>    - Check the link plays in a private window.
>    - Paste it into the submission form with the repo link and the writeup from `docs/SUBMISSION.md`.
>
> If you can drive a browser (for example Playwright), also record a silent, captioned walkthrough of the live app with the same shot list as a backup I can narrate over. Never invent results or show fake data.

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
