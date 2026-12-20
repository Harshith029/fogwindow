# FogWindow

**Leave when the fog lifts on *your* route.**

FogWindow tells drivers in North India's winter fog belt when to set off so they don't drive into dense fog, whether it's a 40 km office commute or a 500 km highway trip. It checks the forecast fog at every stretch of the route **at the hour the driver will actually reach it**, compares every departure time in their window, and recommends the safest one.

- **Live app (on AWS):** https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com
- **Try a real foggy night:** [Delhi → Lucknow, replay of 29–30 Dec 2025](https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/?from=Delhi&to=Lucknow&day=tomorrow&leave=05:00&flex=6&mode=replay&replayDate=2025-12-29)
- **Built for:** Winter Hacks 2026 (WeMakeDevs × AWS Builder Center), theme *winter and the festive season*
- **Runs on:** AWS Lambda, Amazon API Gateway, Amazon DynamoDB, AWS CloudFormation

---

![FogWindow home: the headline "Leave when the fog lifts. At the hour you reach it." beside the trip planner, whose LED road sign reads LEAVE 10:30 AM](docs/screenshot-hero.jpg)

| The verdict | Every start time, as an LED bar graph |
|---|---|
| ![FogWindow verdict: leave at 10:30 am instead of 5:00 am, dense fog drops from 253 km to 0 km](docs/screenshot-verdict.jpg) | ![A column per departure from 11 pm to 11 am: red columns full of fog early, the 5:00 plan outlined in red, the 10:30 best outlined in green](docs/screenshot-chart.jpg) |

## The problem

Every winter morning from December to February, dense fog settles over the plains from Punjab to Bihar, home to hundreds of millions of people. Office commuters, school buses, truckers and families on the road set off at the usual time, which is often when fog is at its worst. The headlines repeat every December:

- *Dense Fog Causes Deadly Pile-Up on Agra-Lucknow Expressway* ([DriveSpark](https://www.drivespark.com/off-beat/agra-lucknow-expressway-fog-pileup-tips-to-drive-in-the-fog-011-080059.html))
- *After fog-related crashes: NHAI steps up safety drive, enhances visibility measures across national highways* ([Business Today, 15 Dec 2025](https://www.businesstoday.in/india/story/after-fog-related-crashes-nhai-steps-up-safety-drive-enhances-visibility-measures-across-national-highways-506744-2025-12-15))
- *Fog alert in Uttar Pradesh: speed limits slashed on expressways* ([India TV, 18 Dec 2025](https://www.indiatvnews.com/uttar-pradesh/fog-alert-in-uttar-pradesh-speed-limits-slashed-on-expressways-overspeeding-to-invite-e-challan-till-february-15-2025-12-18-1022354))

The best advice a driver gets today is a rule of thumb, such as *"leave after 9 am"* on Delhi to Lucknow ([a travel operator's fog-season guide](https://www.trivenicabs.in/fog-season-on-north-india-highways)).

A rule of thumb can't see that fog lifts at different times in different districts. A 500 km drive crosses several fog banks, each at a different hour. A weather app shows fog **where you are now**, not where you'll be at 7:40 AM.

## What FogWindow does

1. You enter **From**, **To**, when you plan to leave (IST), and how many hours you can shift.
2. FogWindow routes the drive over real roads (OpenStreetMap via OSRM) and places a check-point every ~20 km.
3. For every check-point it fetches the **hourly forecast** of visibility, humidity and wind (Open-Meteo), and turns it into **IMD fog categories**.
4. It **simulates the drive** for every departure in your window (every 30 min), slowing down in fog, so it knows which stretch you reach at which hour.
5. It recommends the departure with the least fog (closest to your plan among near-ties) and shows you why:
   - a plain-language verdict, e.g. *"Leave at 10:30 am instead of 5:00 am: dense fog drops from 253 km to 0 km"*
   - a bar for every departure time, so you can see the whole morning at a glance
   - a **time-and-distance fog chart**: distance runs left to right, time runs downwards, fog banks are white, and your drive is a line through them
   - the route on a map, coloured by the fog you'd meet on each stretch

**Replay mode** re-runs a real foggy night, 29 to 30 Dec 2025, from the **archived forecast** (Open-Meteo historical forecast API), so you can see what FogWindow would have told you then.

### Real results (from real forecasts, not made up)

| Trip | Planned departure | FogWindow's pick |
|---|---|---|
| Delhi → Lucknow, 30 Dec 2025 (replay) | 5:00 AM: 253 km in dense fog, 8 h 34 min on the road | **10:30 AM:** 0 km of fog, 5 h 38 min on the road |
| Delhi → Agra, 30 Dec 2025 (replay) | 6:00 AM: the whole 204 km in dense fog | **10:30 AM:** 0 km of fog |
| Noida → Gurugram office commute, 30 Dec 2025 (replay) | 7:00 AM: all 38 km in dense fog | **10:30 AM:** no dense fog |
| Lucknow → Kanpur, 30 Dec 2025 (replay) | 7:00 AM: all 78 km in dense fog | **10:00 AM:** 24 km dense (best within ±3 h) |
| Delhi → Lucknow, 21 Dec 2026 (live, as of 20 Dec) | 5:00 AM: 40 km of fog | **8:30 AM:** 0 km of fog |
| Amritsar → Delhi, 21 Dec 2026 (live, as of 20 Dec) | 5:00 AM: 58 km of fog, 19 km dense | **10:30 AM:** 0 km of fog |

## Design

The interface borrows from the thing drivers already trust in fog: the **amber LED sign over an Indian expressway**. The answer is lit in a dot-matrix face ([Doto](https://fonts.google.com/specimen/Doto)), the departure bars and the fog chart are drawn as grids of lamps, and the reading text is set in Geist and Geist Mono. Amber is the only accent colour; green always means *go* and red always means *your current plan*.

Where things sit, and why:

- **Answer first.** The planner sits beside the headline, above the fold, so a first-time visitor can act within seconds. The result opens with one big lit time ("10:30 AM"), and the reasons follow underneath: headline, then numbers, then the strip, chart and map (progressive disclosure).
- **Fewer choices.** Eight one-tap route chips and three "real nights" mean nobody has to type to see the idea work. Each real night replays an archived forecast in one click.
- **Show the loss you avoid.** "253 km less dense fog" counts up, and your original plan stays visible but struck through next to each number, so the gain reads at a glance.
- **Honest waiting.** While a plan runs, the LED sign shows the real steps (finding the road, reading the fog, testing times) instead of a spinner.
- **Easy to pass on.** Every result has a shareable link and a WhatsApp button, because trips in India are usually planned in a family or office group.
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
- The best departure has the lowest exposure. Among near-ties (within 5%), FogWindow picks the one closest to the time you planned.
- All of this is pure, unit-tested code in [`backend/src/fog.mjs`](backend/src/fog.mjs).

## Run it

```bash
# Tests (Node.js 22+): 19 tests for the fog maths, input validation and the HTTP handler
cd backend && npm test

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
backend/src/sources.mjs   Open-Meteo + OSRM clients, with timeouts and a fallback
backend/src/cache.mjs     DynamoDB read-through cache with TTL
backend/src/validate.mjs  Input validation with friendly errors
backend/test/             Node test runner: fog maths, validation, handler (no network)
web/index.html            The page: no inline code, so a strict CSP applies
web/app.js                Planner flow, verdict, departure strip, sharing
web/chart.js              Dot-matrix fog chart on a canvas, with the drive animation
web/map.js                Route map (Leaflet), coloured by the fog on each stretch
web/fx.js                 Motion: scroll reveals, pointer spotlight, count-up, LED sign
web/dom.js                Shared formatters and a safe element builder (no innerHTML)
web/styles.css            Design system: tokens, LED sign, layout, motion
template.yaml             AWS infrastructure (CloudFormation + SAM transform)
scripts/deploy.sh         One-command deploy
```

## Limits, honestly

- **Forecasts can be wrong, and fog can form fast.** FogWindow is a planning aid. Always drive to the conditions you see.
- Fog is checked every ~20 km at 30-minute steps, from forecasts with hourly resolution.
- The speed shares and exposure weights are assumptions, not measurements.
- Open-Meteo's free API is for non-commercial use, and the public OSRM server is a demo server. A production version would use a commercial forecast feed and Amazon Location Service for routing.

## What's next

- **Watch my trip:** Amazon EventBridge Scheduler re-checks saved trips every hour and sends an alert (Amazon SNS or WhatsApp) if the best window moves.
- **Ground truth:** blend in IMD fog bulletins and expressway visibility sensors.
- **Fleet mode** for bus and truck operators, to plan many departures at once.
- **Hindi and voice** (Amazon Polly) for drivers on the road.

## Credits

Weather data: [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0). Roads: [OSRM](https://project-osrm.org/), © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL). Map: [Leaflet](https://leafletjs.com/).
