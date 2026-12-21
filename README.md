# FogWindow

**Leave when the fog lifts on *your* route.**

FogWindow tells drivers in North India's winter fog belt when to set off so they don't drive into dense fog, whether it's a 40 km office commute or a 500 km highway trip. It checks the forecast fog at every stretch of the route **at the hour the driver will actually reach it**, compares every departure time in their window, and recommends the one with the least forecast fog. Give it a time you must arrive by, and it finds the least foggy start that still gets you there, or tells you plainly that none can.

- **Live app (on AWS):** https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com
- **Try a real foggy night:** [Delhi → Lucknow, replay of 29–30 Dec 2025](https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/?from=Delhi&to=Lucknow&day=tomorrow&leave=05:00&flex=6&mode=replay&replayDate=2025-12-29)
- **Built for:** Winter Hacks 2026 (WeMakeDevs × AWS Builder Center), theme *winter and the festive season*
- **Runs on:** AWS Lambda, Amazon API Gateway, Amazon DynamoDB, AWS CloudFormation

---

![FogWindow home: the headline "Leave when the fog lifts. At the hour you reach it." beside the trip planner, whose LED road sign reads LEAVE SMARTER](docs/screenshot-hero.jpg)

| The verdict, for "arrive by 3:00 pm" | Every start time, with the slider |
|---|---|
| ![FogWindow verdict for the Delhi to Lucknow replay with an arrive-by time of 3:00 pm: leave at 7:30 am instead of 5:00 am, dense fog 254 km down to 132 km, arrive 2:46 pm with 14 minutes spare, and a note that only 2 of 7 tested scenarios meet the deadline while a 7:00 am start meets it in 5 of 7](docs/screenshot-verdict.jpg) | ![A column per departure from 11 pm to 11 am, red and full of fog early, with the 5:00 plan, the 7:00 start with more time to spare and the 7:30 pick outlined; below them the slider with its key, the selected 7:30 drive with 132 km of dense fog, and its what-if checks](docs/screenshot-chart.jpg) |

## The problem

Every winter morning from December to February, dense fog settles over the plains from Punjab to Bihar, home to hundreds of millions of people. Office commuters, school buses, truckers and families on the road set off at the usual time, which is often when fog is at its worst. The headlines repeat every December:

- *Dense Fog Causes Deadly Pile-Up on Agra-Lucknow Expressway* ([DriveSpark](https://www.drivespark.com/off-beat/agra-lucknow-expressway-fog-pileup-tips-to-drive-in-the-fog-011-080059.html))
- *After fog-related crashes: NHAI steps up safety drive, enhances visibility measures across national highways* ([Business Today, 15 Dec 2025](https://www.businesstoday.in/india/story/after-fog-related-crashes-nhai-steps-up-safety-drive-enhances-visibility-measures-across-national-highways-506744-2025-12-15))
- *Fog alert in Uttar Pradesh: speed limits slashed on expressways* ([India TV, 18 Dec 2025](https://www.indiatvnews.com/uttar-pradesh/fog-alert-in-uttar-pradesh-speed-limits-slashed-on-expressways-overspeeding-to-invite-e-challan-till-february-15-2025-12-18-1022354))

The best advice a driver gets today is a rule of thumb, such as *"leave after 9 am"* on Delhi to Lucknow ([a travel operator's fog-season guide](https://www.trivenicabs.in/fog-season-on-north-india-highways)).

A rule of thumb can't see that fog lifts at different times in different districts. A 500 km drive crosses several fog banks, each at a different hour. A weather app shows fog **where you are now**, not where you'll be at 7:40 AM.

## What FogWindow does

1. You enter **From**, **To**, when you plan to leave (IST) and how many hours you can shift. Under *More options* you can add a time you must **arrive by**, with an optional buffer.
2. FogWindow routes the drive over real roads (OpenStreetMap via OSRM) and places a check-point every ~20 km.
3. For every check-point it fetches the **hourly forecast** of visibility, humidity and wind (Open-Meteo), and turns it into **IMD fog categories**.
4. It **simulates the drive** for every departure in your window (every 30 min), slowing down in fog, so it knows which stretch you reach at which hour.
5. It ranks the departures (least dense fog first, see [the maths](#how-the-fog-maths-works)) and shows you why:
   - a plain-language verdict, e.g. *"Leave at 10:30 am instead of 5:00 am"*, with dense fog going from 254 km to 0 km
   - cards that put your plan beside the recommended start, a start with **more time to spare**, the least foggy start and, when no start is on time, the earliest arrival. Tap one and the whole page shows that exact drive
   - **why this departure**, in plain words, including what it costs in arrival time
   - a bar for every departure and a **slider**: drag it and the chart, map and fog timeline follow the start you pick
   - a **fog timeline** for the selected start: where on the drive you would meet fog, and at what time
   - **what-if checks** on whichever start you are viewing: fog lingering 30 or 60 minutes longer, driving 10% or 20% slower, a 20 minute break, leaving 30 minutes late. They re-run the same forecast; they are not probabilities
   - a **time-and-distance fog chart**: distance runs left to right, time runs downwards, and your drive is a line through the fog
   - the route on a map, coloured by the fog you'd meet on each stretch

**Replay mode** re-runs a real foggy night, 29 to 30 Dec 2025, from the **archived forecast** (Open-Meteo historical forecast API), so you can see what FogWindow would have told you then.

### Real results (from real forecasts, not made up)

All from the archived forecast for the foggy morning of 30 Dec 2025, as the live app shows them. To see the second row yourself, open [the 3 pm example](https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/?from=Delhi&to=Lucknow&day=tomorrow&leave=05:00&flex=6&mode=replay&replayDate=2025-12-29&arriveBy=15:00) or [its 7:00 am alternative](https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/?from=Delhi&to=Lucknow&day=tomorrow&leave=05:00&flex=6&mode=replay&replayDate=2025-12-29&arriveBy=15:00#on=2025-12-30&drive=2025-12-30T07:00). Distances are modelled from the forecast, not observed fog.

| Trip | Planned departure | FogWindow's pick |
|---|---|---|
| Delhi → Lucknow | 5:00 AM: 254 km in dense fog, arrives 1:34 PM | **10:30 AM:** no fog, arrives 4:08 PM |
| Delhi → Lucknow, must arrive by 3:00 PM | 5:00 AM: 254 km in dense fog | **7:30 AM:** 132 km in dense fog, arrives 2:46 PM with 14 min to spare, on time in 2 of 7 what-ifs. **More time to spare, 7:00 AM:** 152 km in dense fog, arrives 2:24 PM, on time in 5 of 7. The "leave after 9" rule still meets 71 km of dense fog and arrives 3:28 PM |
| Delhi → Agra | 6:00 AM: dense fog for 204 km, the whole route | **10:30 AM:** no fog, arrives 1 h 56 min later |
| Noida → Gurugram office commute | 7:00 AM: dense fog for 38 km, the whole route | **11:00 AM:** no fog of any level |

The same comparison over 80 archived route-dates is below, in [Does it hold up?](#does-it-hold-up).

## Does it hold up?

[`scripts/evaluate.mjs`](scripts/evaluate.mjs) replays **8 routes on 10 winter mornings** (Dec 2025 to Feb 2026) through the live API in replay mode, 25 start times each: **2,000 departures**. The full method, every route-date and the limits are in [`docs/EVALUATION.md`](docs/EVALUATION.md).

| Start | Route-dates with dense fog | Dense fog, total |
|---|---|---|
| The planned start, as a user would enter it | 53 of 80 | 6,222 km |
| Leave at 9:00, the rule of thumb | 39 of 80 | 1,852 km |
| FogWindow's pick | 5 of 80 | 126 km |

- FogWindow's pick met 98% less dense fog than the planned start, and never more on any route-date. That is expected by construction: it ranks dense fog first, in the same forecast it is scored on. It shows how much fog FogWindow's ranking can avoid, not proof that the fog was real.
- The cost is time: it arrived a median **2 h 51 min** later than the planned start.
- Leaving at 9:00 still met dense fog on 37 of the 53 route-dates where the planned start did.
- All of it is archived model data (Open-Meteo Historical Forecast), not observed visibility.

## Design

The interface borrows from the thing drivers already trust in fog: the **amber LED sign over an Indian expressway**. The answer is lit in a dot-matrix face ([Doto](https://fonts.google.com/specimen/Doto)), the departure bars and the fog chart are drawn as grids of lamps, and the reading text is set in Geist and Geist Mono. Amber is the only accent colour; green always means *go* and red always means *your current plan*.

Where things sit, and why:

- **Answer first.** The planner sits beside the headline, above the fold, so a first-time visitor can act within seconds. The result opens with one big lit time ("10:30 AM"), and the reasons follow underneath: headline, then numbers, then the strip, chart and map (progressive disclosure).
- **Fewer choices.** Eight one-tap route chips and four "real nights" examples mean nobody has to type to see the idea work. Each real night replays an archived forecast in one click.
- **Show the loss you avoid.** "254 km less dense fog" counts up, and your original plan stays visible but struck through next to each number, so the gain reads at a glance.
- **Honest waiting.** While a plan runs, the LED sign shows the real steps (finding the road, reading the fog, testing times) instead of a spinner.
- **Easy to pass on.** Every result has a WhatsApp button and a link that reopens the same drive on the same date, because trips in India are usually planned in a family or office group.
- **Calm motion.** Fog drifts behind the page and thins as you scroll, and elements light up as they enter view. All motion turns off under *reduce motion*, and status changes are announced to screen readers.

## Built on AWS

```mermaid
flowchart LR
  U[Driver's browser] -->|HTTPS| G[Amazon API Gateway<br/>HTTP API, throttled]
  G --> L[AWS Lambda<br/>Node.js 22, arm64]
  L <-->|read-through cache, TTL| D[(Amazon DynamoDB)]
  L -->|hourly visibility, humidity, wind| M[Open-Meteo<br/>forecast + archive + geocoding]
  L -->|road geometry| O[OSRM<br/>OpenStreetMap roads]
  L -.->|JSON logs| C[Amazon CloudWatch]
```

| Service | What it does here |
|---|---|
| **AWS Lambda** | Plans trips (`GET /api/plan`) and serves the web app. One function, nothing to install: it uses the AWS SDK built into the Node.js 22 runtime. |
| **Amazon API Gateway (HTTP API)** | Public HTTPS endpoint, throttled to 10 requests/s (burst 20) so traffic can't run up a bill. |
| **Amazon DynamoDB** | Read-through cache with TTL: geocoding 30 days, routes 7 days, live forecasts 30 minutes, replays 30 days. Repeat plans are fast and the free data APIs aren't hammered. A cache failure never fails a request. |
| **AWS CloudFormation (SAM transform)** | The whole stack is [`template.yaml`](template.yaml), deployed by one script. The function's IAM role can only `GetItem`/`PutItem` on its own table. |
| **Amazon CloudWatch Logs** | One structured JSON log line per plan: route length, options scored, cache hits, latency. |
| **Amazon S3** | Private, public-access-blocked bucket for deployment artifacts. |

**Security and reliability.** The page ships a strict Content Security Policy with no inline scripts or styles (every dynamic style goes through the CSSOM), plus HSTS, a permissions policy and `nosniff`. Static files are served only by flat name, so no path can leave the bundle. Every outside call has a timeout and one retry, and the budget fits inside the Lambda timeout with room for the cache. Errors come back as a JSON envelope: 400 with a readable message for bad input, 502 when a weather or road service is down, 500 for anything else, never with internals.

## How the fog maths works

Fog levels follow the IMD visibility categories:

| Level | Visibility | Counts towards exposure | Safe share of cruising speed |
|---|---|---|---|
| Clear | over 1 km | 0 | 100% |
| Shallow | 500 m to 1 km | 0.15 per km | 90% |
| Moderate | 200 to 500 m | 1 per km | 70% |
| Dense | 50 to 200 m | 3 per km | 50% |
| Very dense | under 50 m | 6 per km | 35% |

- Weather models under-forecast radiation fog, so **near-saturated, calm air** (humidity ≥ 98% and wind ≤ 6 km/h) lifts a stretch to at least *moderate*, and humidity ≥ 95% with wind ≤ 9 km/h lifts it to at least *shallow*. Humidity can raise a level, never lower it.
- The speed shares are planning assumptions, chosen so stopping distance stays inside the visibility. They keep the simulation honest: fog slows you down, so leaving later often costs less time than it looks.
- Departures are ranked by **dense fog km** (levels 3 and 4) first, then overall fog exposure, then closeness to the time you planned, then earlier arrival, then earlier departure. The top one is the "least fog" start.
- With an **arrive-by time**, the recommendation is the least foggy start that arrives on time, buffer included. If no start in the window can make it, FogWindow says so and shows the earliest arrival instead of promising one.
- Check-point distances are scaled to the router's road distance, so a 487 km route scores 487 km.
- **What-if checks** re-run every start seven ways (as forecast; fog 30 or 60 min later; 10% or 20% slower; a 20 min break; leaving 30 min late) and report how many still arrive in time, the arrival range, the most dense fog and the latest arrival. They reuse the forecast already loaded, so they cost no extra weather or routing calls.
- **More time to spare.** When the least foggy on-time start is fragile, FogWindow also offers the least foggy start that arrives on time in at least 5 of the 7 what-ifs, in more of them than the recommendation, with at least 10 more minutes in hand. The card states what that costs in fog. Five of seven is a product rule of thumb, not a safety limit, and the extra margin is never described as safer. If no start qualifies, or part of the forecast is missing, no such card appears.
- **Arrival times are rounded up** to the next minute everywhere, so "arrive 2:46 pm" and "14 min spare" before 3:00 pm always agree with the deadline check, which uses exact seconds.
- All of this is pure, unit-tested code in [`backend/src/fog.mjs`](backend/src/fog.mjs), [`scenarios.mjs`](backend/src/scenarios.mjs) and [`margin.mjs`](backend/src/margin.mjs).

## Run it

```bash
# Tests (Node.js 22+): 115 tests for the fog maths, planning, what-ifs, sources, input validation, the HTTP
# handler, and the page's own numbers and links. Two of them check 4,000 random forecasts
cd backend && npm test

# Browser tests with no network: every start time, card, link and archived example, plus the layout at 11 widths.
# Needs Playwright; PLAYWRIGHT_MODULE and CHROME_PATH choose the copies to use
node scripts/browser-flows.cjs

# Re-run the archived-forecast evaluation from its cached responses (no network)
node scripts/evaluate.mjs --offline

# Run the whole app locally against live data (no AWS account needed)
node scripts/dev-server.mjs        # then open http://127.0.0.1:8787

# One real plan in the terminal
node scripts/local-plan.mjs Delhi Lucknow replay 05:00

# Deploy to your AWS account (AWS CLI v2, no SAM CLI needed)
aws login
bash scripts/deploy.sh
```

## Project layout

```
backend/src/index.mjs     Lambda handler: routes, static files, error envelope
backend/src/plan.mjs      Orchestration: geocode -> route -> sample -> forecast -> score
backend/src/fog.mjs       Pure fog maths (levels, sampling, trip simulation, ranking)
backend/src/scenarios.mjs The seven what-ifs, for every start
backend/src/margin.mjs    Picks the start with more time to spare
backend/src/sources.mjs   Open-Meteo + OSRM clients: timeouts, one retry, response checks
backend/src/cache.mjs     DynamoDB read-through cache with TTL
backend/src/validate.mjs  Input validation with friendly errors
backend/test/             Node test runner: engine, sources, validation, handler, web model (no network)
web/index.html            The page: no inline code, so a strict CSP applies
web/app.js                Planner flow, requests, sharing
web/model.js              Plain-language verdicts, deadline wording, share text
web/link.js               Shareable links: which day and which start they open
web/views.js              Verdict, cards, why, fog timeline and what-if panels
web/sim.js                Departure slider: strip, chart, map and timeline follow it
web/chart.js              Dot-matrix fog chart on a canvas, with the drive animation
web/map.js                Route map (Leaflet), coloured by the fog on each stretch
web/fx.js                 Motion: scroll reveals, pointer spotlight, count-up, LED sign
web/dom.js                Shared formatters and a safe element builder (no innerHTML)
web/styles.css            Design system: tokens, LED sign, layout, motion
template.yaml             AWS infrastructure (CloudFormation + SAM transform)
scripts/deploy.sh         One-command deploy
scripts/evaluate.mjs      Archived-forecast evaluation (results in eval/, write-up in docs/)
scripts/browser-check.cjs Playwright checks of the live page: copy, slider, no null text
scripts/browser-flows.cjs Playwright checks of every flow, against scripts/offline-server.mjs
scripts/offline-server.mjs The real API on one recorded night, for tests without network
```

## Limits, honestly

- **Forecasts can be wrong, and fog can form fast.** FogWindow is a planning aid, not a guarantee. Always drive to the conditions you see.
- Fog is checked every ~20 km at 30-minute steps, from forecasts with hourly resolution.
- The speed shares and exposure weights are assumptions, not measurements.
- Replays and the evaluation use archived model forecasts, not observed visibility, so they show what FogWindow would have advised, not what drivers met.
- The what-if checks are deterministic re-runs of one forecast, not probabilities.
- Open-Meteo's free API is for non-commercial use, and the public OSRM server is a demo server. A production version would use a commercial forecast feed and Amazon Location Service for routing.

## What's next

- **Watch my trip:** Amazon EventBridge Scheduler re-checks saved trips every hour and sends an alert (Amazon SNS or WhatsApp) if the best window moves.
- **Ground truth:** blend in IMD fog bulletins and expressway visibility sensors.
- **Fleet mode** for bus and truck operators, to plan many departures at once.
- **Hindi and voice** (Amazon Polly) for drivers on the road.

## Credits

Weather data: [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0). Roads: [OSRM](https://project-osrm.org/), © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL). Map: [Leaflet](https://leafletjs.com/).

AI tools: we used Claude Code for development and OpenAI Codex for testing and review. The demo uses Sarvam AI narration.
