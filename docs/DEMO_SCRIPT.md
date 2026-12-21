# FogWindow demo film (2:50, limit 3:00)

_The film was recorded before the app rounded arrivals up to the next minute, so the live app now shows each arrival below one minute later (1:34, 2:46, 3:28 and 4:08 PM, and 3:22 PM with fog lingering an hour). The fog distances and the 2 of 7 are unchanged. The "More time to spare" panel at 1:22 is from the current app._

The film opens on the answer, shows the live app, the AWS stack and a measured request, then the evaluation and the limits. Every number on screen and in the narration comes from the live app, its API or [`EVALUATION.md`](EVALUATION.md); the second table says where. Replays use archived forecasts, so their fog figures are modelled, not observed, and the film says so on screen.

## Script

| Time | Chapter | On screen | Narration |
|---|---|---|---|
| 0:00 | Cold open | The 30 Dec 2025 replay of Delhi → Lucknow as three lit rows (5:00, 7:30 and 10:30) with dense fog and arrival against a 3:00 PM wedding, labelled "archived forecast replay, all figures modelled"; in between, the app's bars with the 5:00 and 10:30 starts marked | A family drive, Delhi → Lucknow, for a wedding at 3 PM. Leave at 5:00 AM, and you'd spend over 5 hours in dense fog. Wait till 10:30, and the dense fog is gone, but you miss the wedding. With FogWindow, you see the middle ground: 7:30. About half the dense fog, and there by 2:45 PM. |
| 0:19 | 01 The problem | Three fog headlines from December 2025, the ones linked in the README | Every winter, dense fog blankets North India's highways at dawn, and it doesn't clear everywhere at once. What matters is the fog where you'll be, when you get there. So people guess: leave after 9. |
| 0:32 | 02 FogWindow | The name, the tagline and a bar for every start time | FogWindow replaces the guess. It simulates every departure on your real route, and ranks them by fog. For families, commuters, school buses and truckers. |
| 0:42 | 03 Demo | A screen recording of the live app on the replay, with labels: the 25 bars; 10:30 with no dense fog, arriving 4:07 PM; 9:00 with 71 km, arriving 3:27 PM; "arrive by 3:00 PM" under *More options*; the 7:30 verdict, cards and "why"; the slider moving the chart, map and fog timeline; the time-and-distance chart; the what-if panel; with music only, the app's "More time to spare" panel (7:00 is on time in 5 of 7, with 20 km more dense fog). Then the live forecast for Delhi → Agra on a phone-sized screen | Here's that trip, replayed from archived forecasts. Each bar is a departure, half an hour apart. Taller and redder means more fog. 10:30 has zero dense fog, but arrives at 4:07 PM. And the leave-after-9 rule? 71 km of dense fog, and still late. Set "arrive by 3 PM", and FogWindow picks 7:30, and explains why. Drag the slider, and the map, chart and fog timeline update instantly. Here's the whole picture: distance across, time down. The bright band is fog, and 5 AM drives straight through it. Then it stress-tests that pick. Only 2 of 7 what-ifs still make 3 o'clock. If fog lingers an hour, you arrive at 3:21 PM. And it works live, on any phone, with no sign-up. |
| 1:31 | 04 How it works | The real 487 km route with its 25 check-points, a simulated 5:00 drive slowing down in fog, and the IMD fog levels with the share of speed assumed in each | Under the hood: OSRM routes the trip, with a checkpoint every 20 km. Each gets an hourly visibility forecast from Open-Meteo, mapped to IMD fog levels, and the simulated drive slows down in fog. |
| 1:44 | 05 Built on AWS | Browser → API Gateway → Lambda → DynamoDB, the cache expiry times, OSRM and Open-Meteo outside AWS, the SAM template around the stack and the two-action IAM policy | It all runs serverless on AWS, in Mumbai. API Gateway takes every request, throttled at 10 a second. Lambda, on Graviton, plans each trip, and DynamoDB caches routes and forecasts, each with its own expiry. One SAM template deploys the lot, with a least-privilege role. |
| 2:04 | 05 Live proof | The same live request made twice: cache misses and 1,287 ms in Lambda, then cache hits and 27 ms | A live request on a brand-new road misses both caches: 1.3 seconds in Lambda. Ask again, and both hit DynamoDB: 27 milliseconds. |
| 2:14 | 06 Does it hold up? | An 8 × 10 grid of route-dates coloured by dense fog, first for the planned start and then for FogWindow's pick, and the dense-fog totals for the planned start, leaving at 9:00 and the pick | Does it hold up? We replayed 8 routes on 10 winter mornings: 2,000 departures. The usual start met dense fog on 53 of 80 trips. FogWindow's pick cut those dense-fog km by 98%, arriving a median 2 h 51 min later. |
| 2:30 | 07 What we learned | The replay's fog as a grid of dots, distance across and time down, with the 5:00, 7:30 and 10:30 drives drawn through it, and the limits | What we learned: fog is a time and distance problem, not a map problem. It's a planning aid built on forecasts, not a guarantee. Always drive to the conditions. Next: morning fog alerts, and Hindi. |
| 2:43 | Outro | Name, tagline, live URL, repo, team and data credits | FogWindow. Leave when the fog lifts, on your route. |

## Where the numbers come from

| What the film says | Source |
|---|---|
| 5:00 start: 254 km of dense fog (5 h 52 min of driving in it), arrive 1:33 PM | Live API, replay of the forecast issued 29 Dec 2025 for 30 Dec: Delhi → Lucknow, 05:00, ±6 h. The time in fog sums the stretches at levels 3 and 4 from the 5:00 departure's `levels` and `offsets` |
| 7:30: 132 km dense, arrive 2:45 PM. 10:30: none, arrive 4:07 PM. 9:00: 71 km, arrive 3:27 PM | The same request with `arriveBy=15:00`; its `recommendations.withinDeadline` is 7:30 |
| 2 of 7 what-ifs arrive by 3:00 PM; fog lingering 1 h means arriving 3:21 PM with 193 km dense | The app's "What if the day doesn't go to plan?" panel for that request |
| 7:00: on time in 5 of 7 what-ifs, 152 km dense against 132 km | The app's verdict panel for the same request, captured from the live site on 21 Dec |
| Delhi → Agra live: leave 9:00 instead of 7:00, dense fog 107 → 77 km, arrive 12:38 PM on 22 Dec | The live forecast as recorded on the morning of 21 Dec. Live answers change every hour |
| 1,287 ms with both caches missing, 27 ms with both hitting | Two live requests for Agra → Kanpur at 05:24 IST on 21 Dec; the Lambda REPORT lines in CloudWatch Logs show 1286.99 ms and 26.93 ms |
| 2,000 departures; 53 of 80; 6,222, 1,852 and 126 km; −98%; a median 2 h 51 min later | [`EVALUATION.md`](EVALUATION.md) and `eval/results.json` |

## Rules for any re-cut

- Under 3:00, on YouTube (public or unlisted), and checked signed out before the link goes into the form.
- Replays are archived forecasts: say "modelled" or "archived forecast", never observed fog. What-ifs are re-runs of one forecast, not probabilities.
- No account IDs, ARNs or keys on screen.
- No "safest", "guaranteed" or "road clear": FogWindow recommends the lowest forecast fog.

## Recording it again by hand

If the film can't be used, record the live app at 1280×720 or larger, browser zoom 100%, with the system's reduce-motion setting off (it switches off the page's animations). This link plans the arrive-by example straight away:

https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/?from=Delhi&to=Lucknow&day=tomorrow&leave=05:00&flex=6&mode=replay&arriveBy=15:00

Then follow the demo rows above: the bars, the verdict and cards, the slider, the chart, the what-if panel. For the AWS part, show the CloudFormation stack `fogwindow`, the Lambda function and the DynamoDB table in ap-south-1, with the account ID out of the frame.
