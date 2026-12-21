# FogWindow evaluation on archived forecasts

This is a reproducible check of what FogWindow's planner recommends when it runs on archived weather-model forecasts for its 8 preset routes on 10 winter mornings (December 2025 to February 2026). It compares the planner's pick with simple alternatives **inside the same model**. It is a simulation on archived model data. It is not a comparison with observed fog, and it is not a safety validation: nothing here shows that following the advice makes a drive safer.

- Script: [`scripts/evaluate.mjs`](../scripts/evaluate.mjs) (Node 22+, no dependencies, no credentials)
- Results: [`eval/results.json`](../eval/results.json), one record per route-date plus the summary
- Raw API responses: `eval/cache/*.json` (verbatim bodies), `*.meta.json` (URL, status, time) and `eval/cache/requests.jsonl` (every HTTP attempt)

## What was run

The script called the deployed public API in replay mode:

```
GET https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/api/plan
    ?from=..&to=..&day=tomorrow&leave=HH:MM&flex=6&mode=replay&replayDate=YYYY-MM-DD
```

In replay mode the API treats 18:00 IST on `replayDate` as "now" and plans the drive on the next morning. It fetches hourly visibility, relative humidity and wind for every checkpoint on the route from the Open-Meteo Historical Forecast API, for `replayDate` and the two days after it. The 80 responses were fetched between 05:12 and 05:17 IST on 21 December 2026 (23:42:59 to 23:47:02 UTC on 20 December), after the upgraded engine, git commit `ae7fef5`, went live at 05:07 IST. Each departure in them carries `depart`, `arrive`, `denseKm`, `fogKm`, `unknownKm`, `exposure`, `levels` and `offsets`, plus the newer `allFogKm`, `shallowKm`, `complete` and `coverage`; every response also carries `recommendations`, `stability`, `deadline` and `forecast`. The deployed code was not inspected from here; the results are consistent with the planner code at `ae7fef5`: re-deriving the exposure and the pick with that revision's rules reproduced the API's results (see "Checks on the API output"). An earlier run of this evaluation, fetched 04:38 to 04:43 IST the same morning from the previous deployment, was replaced by this one; the "What the results show" section mentions the one difference that matters.

Requests were made one at a time, each at least 3 s after the previous response, with retries and backoff on 429 and 5xx, and a hard limit of 90 requests over all runs. Every raw response is cached, so a rerun with `--offline` reproduces every number from the cache without touching the network.

### Routes

The app's presets at revision 73bbea1: the eight route chips in `web/app.js`, which keep the form defaults in `web/index.html` (leave 05:00, flexible by ±6 hours), and the three "real nights" cards in `web/index.html`, which set their own departure time.

| Route | Road distance (OSRM) | Checkpoints | Preferred departure (A) | Window | Source in the app |
|---|---:|---:|---|---|---|
| Delhi → Lucknow | 487.0 km | 25 | 05:00 | ±6 h | night card and chip |
| Noida → Gurugram | 38.3 km | 5 | 07:00 | ±6 h | night card and chip |
| Delhi → Agra | 204.1 km | 21 | 06:00 | ±6 h | night card and chip |
| Delhi → Chandigarh | 259.2 km | 25 | 05:00 | ±6 h | chip (form default time) |
| Delhi → Jaipur | 303.3 km | 25 | 05:00 | ±6 h | chip (form default time) |
| Amritsar → Delhi | 465.5 km | 25 | 05:00 | ±6 h | chip (form default time) |
| Kanpur → Varanasi | 348.1 km | 25 | 05:00 | ±6 h | chip (form default time) |
| Patna → Varanasi | 240.7 km | 25 | 05:00 | ±6 h | chip (form default time) |

A ±6 hour window scored every 30 minutes gives 25 departures per route-date, for example 23:00 the evening before to 11:00 for a 05:00 plan. Distances and checkpoint counts are as the API returned them; they were the same on every date.

### Dates

Ten replay dates were chosen by hand to spread across the 2025-26 fog season, before looking at any results: 14, 18, 22, 26 and 29 December 2025, and 3, 8, 14, 20 January and 10 February 2026. Each trip runs on the following morning (15 December 2025 to 11 February 2026). The script would have swapped a date with no valid route for a spare (11 January 2026, then 31 December 2025). None needed swapping.

### How FogWindow scores a departure

This is the deployed planner's logic (`backend/src/fog.mjs` and `plan.mjs` at `ae7fef5`), not something the evaluation adds.

1. The road comes from the public OSRM router (OpenStreetMap). The planner places checkpoints along it every 10 to 30 km (25 on most of these routes) and gives each the stretch of road half-way to its neighbours; the stretches are normalised to add up to the router's distance.
2. Each checkpoint's hourly visibility is mapped to the IMD fog categories:

   | Level | IMD category | Visibility |
   |---|---|---|
   | 0 | Clear | 1 km or more |
   | 1 | Shallow fog | 500 m to 1 km |
   | 2 | Moderate fog | 200 to 500 m |
   | 3 | Dense fog | 50 to 200 m |
   | 4 | Very dense fog | under 50 m |

   FogWindow then raises the level (never lowers it) when the air is near-saturated and calm: at least moderate when relative humidity is 98% or more and wind 6 km/h or less, and at least shallow when humidity is 95% or more and wind 9 km/h or less. This uplift is FogWindow's own heuristic.
3. It drives the route from each departure time, stretch by stretch, using the fog level at the hour the car reaches each checkpoint. It slows to a share of the router's normal speed in fog (1, 0.9, 0.7, 0.5 and 0.35 for levels 0 to 4) and adds up an exposure score with weights 0, 0.15, 1, 3 and 6 per km. **The visibility bands come from IMD. The speed factors and exposure weights are FogWindow's own heuristics**, not measurements, and every arrival time below depends on them.
4. Its recommendation is the departure ranked first by `compareTrips` in `backend/src/fog.mjs`, with no tolerance band: (1) the least dense fog (levels 3 and 4), then (2) the lowest exposure, then (3) the departure closest to the preferred time, then (4) the earlier arrival, then (5) the earlier departure. Only departures fully covered by the forecast are ranked.

### The departures compared

| | Departure | Who chooses it |
|---|---|---|
| **A** | The preferred departure (`data.planned`) | The traveller |
| **B** | 09:00 IST, a common rule of thumb ("leave after 9 am", cited in the README for Delhi → Lucknow), applied to every route. Used only when 09:00 is inside the ±6 h window, which it is for every preset. | Rule of thumb |
| **C** | FogWindow's pick (`data.best`): least dense fog first, then lowest exposure, then nearest the preferred time, then earlier arrival, then earlier departure | The app |
| **D** | Deadline-aware pick: among the scored departures that arrive no later than A's arrival **plus 90 minutes**, the one with the fewest dense km, then the lowest exposure, then the nearest the preferred time, then the earliest. | This evaluation. The app has no arrive-by option. |
| **D-late** | Sensitivity variant of D: the same rule, but never leaving earlier than A. | This evaluation |

The 90-minute tolerance is an assumption of this evaluation, standing in for a traveller who can arrive a little late but not hours late. D may pick a departure earlier than A, including one the evening before, because earlier departures also meet the deadline. It turned out to do so on most route-dates, which is why D-late was added: it shows what the deadline rule gives a traveller who will not set off earlier than planned. Because A always meets its own deadline, neither D nor D-late can have more dense km than A. That is a property of the definition, not a finding.

### Metrics

- **Dense km**: km of the drive at IMD levels 3 and 4 (visibility under 200 m), as the API reports it (`denseKm`).
- **Moderate or worse km**: levels 2 to 4 (the API's `fogKm`).
- **Fog of any level km**: levels 1 to 4. The upgraded API reports it as `allFogKm` (with `shallowKm` for level 1 alone); the script uses that field, and falls back to adding up the per-stretch `levels` only when it is absent, which did not happen in this run.
- **Improves on A**: strictly fewer dense km than A.
- **Km avoided**: A's dense km minus C's (or D's, or D-late's). It can be negative.
- **Arrival change**: arrival minus A's arrival. Positive means later.
- **Valid route-date**: HTTP 200, a road route from OSRM (not the straight-line fallback), the preferred departure fully covered by the forecast, all 25 departures scored, a recommendation returned and no warning notes from the API. Everything else is listed as incomplete or failed and left out of the headline numbers.

Medians are over valid route-dates. Totals add km across route-dates, so long routes (Delhi → Lucknow is 487 km, Noida → Gurugram 38 km) dominate them.

The script also checks the API's own arithmetic: it re-drives every scored departure from the raw hourly grid in the response and re-adds each departure's km per fog band from its per-stretch levels.

## Results

<!-- BEGIN GENERATED RESULTS: scripts/evaluate.mjs rewrites this block -->

_Generated 2026-12-20T23:49:26.438Z by `node scripts/evaluate.mjs` from the cached responses in `eval/cache/`. Rerun the script instead of editing this block._

### Headline numbers

- Route-dates: 80 valid of 80 planned (0 incomplete, 0 failed). Departures scored: 2000.
- Preferred departure (A) met dense fog on 53 of 80 (66.3%) route-dates: 6222.0 km in total, median 29.0 km.
- FogWindow's pick (C) had less dense fog than A on 53 of 80 (66.3%); dense km 6222.0 → 126.0 (6096.0 km avoided; median per route-date 29.0 km, or 107.4 km where A met dense fog). Arrival change against A: median +2:51, range -7:11 to +4:54.
- Deadline-aware pick (D, arriving by A + 90 min) had less dense fog than A on 53 of 80 (66.3%); dense km 6222.0 → 2082.8 (4139.2 km avoided, median 28.1 km). Median arrival change -5:11, because D usually leaves earlier: earlier than A on 53 (median -6:00 on those; 35 with dense fog at A), later on 24, unchanged on 3 route-dates. 29 of D's picks were the first departure in the window.
- The same deadline rule without earlier departures (D-late) had less dense fog than A on 42 of 80 (52.5%); dense km 6222.0 → 3451.3 (2770.7 km avoided). Median arrival change +1:17, at most +1:29.
- C or D improved on A on 53 of 80 (66.3%). Where A met dense fog, C improved on 53 of 53 (100%), D on 53 of 53 (100%) and D-late on 42 of 53 (79.2%).
- C moved the departure later on 70 (median +4:30 on those), earlier on 7 and kept it on 3 route-dates. 8 of C's picks were the last departure in the window.
- Leaving at 09:00 (B) still met dense fog on 39 of 80 (48.8%) route-dates (1852.4 km in total): on 37 of 53 (69.8%) of those where A met dense fog, and on 2 of 27 (7.4%) where A had none. B arrived within A + 90 min on 1 of 80 (1.3%). C had fewer dense km than B on 39 of 80 (48.8%), more on 0 of 80 (0%).
- No dense fog at the preferred time, so no dense km to avoid: 27 route-dates. C still moved the departure on 24 of 27 (88.9%) of them (median arrival change +1:54) to avoid shallow or moderate fog, and met dense fog on 0 of 27 (0%).
- Dense fog at A but no improvement: C 0, D 0, D-late 11 route-dates.
- C had more dense fog than A on 0 of 80 (0%). C had more fog of any level (1-4) than A on 0 of 80 (0%).

### Summary by strategy

| Metric (valid route-dates) | A preferred | B 09:00 | C FogWindow pick | D deadline-aware | D-late (no earlier than A) |
|---|---:|---:|---:|---:|---:|
| Route-dates | 80 | 80 | 80 | 80 | 80 |
| With any dense fog (levels 3-4) | 53 of 80 (66.3%) | 39 of 80 (48.8%) | 5 of 80 (6.3%) | 26 of 80 (32.5%) | 47 of 80 (58.8%) |
| Dense km, total | 6222.0 | 1852.4 | 126.0 | 2082.8 | 3451.3 |
| Dense km, median | 29.0 | 0.0 | 0.0 | 0.0 | 14.4 |
| Moderate or worse (levels 2-4) km, total | 9244.5 | 2710.0 | 204.7 | 4981.9 | 5676.0 |
| Fog of any level (1-4) km, total | 13962.1 | 3826.4 | 411.7 | 9041.9 | 9067.4 |
| Exposure score, median | 150.2 | 35.7 | 0.0 | 33.4 | 94.1 |
| Arrival vs A, median (h:mm) | 0:00 | +2:44 | +2:51 | -5:11 | +1:17 |
| Arrival vs A, max (h:mm) | 0:00 | +4:26 | +4:54 | +1:27 | +1:29 |
| Departure vs A, median (h:mm) | 0:00 | fixed 09:00 | +4:30 | -5:00 | +1:30 |

### Every route-date

Cells show departure (IST) · dense km. Arrival changes are against A. "-1d" means the evening before.

| Route | Trip morning | A preferred | B 09:00 | C FogWindow | C arrival | D deadline-aware | D arrival | D-late | D-late arrival | Status |
|---|---|---|---|---|---:|---|---:|---|---:|---|
| Delhi → Lucknow | 2025-12-15 | 05:00 · 0.0 | 09:00 · 0.0 | 09:30 · 0.0 | +3:53 | 06:30 · 0.0 | +1:06 | 06:30 · 0.0 | +1:06 | valid |
| Noida → Gurugram | 2025-12-15 | 07:00 · 14.4 | 09:00 · 0.0 | 10:00 · 0.0 | +2:41 | 01:30 · 0.0 | -5:49 | 07:00 · 14.4 | 0:00 | valid |
| Delhi → Agra | 2025-12-15 | 06:00 · 127.6 | 09:00 · 61.2 | 11:30 · 0.0 | +3:49 | 01:00 · 97.0 | -5:14 | 06:00 · 127.6 | 0:00 | valid |
| Delhi → Chandigarh | 2025-12-15 | 05:00 · 10.8 | 09:00 · 21.6 | 10:30 · 0.0 | +4:50 | 23:00 (-1d) · 0.0 | -6:38 | 05:00 · 10.8 | 0:00 | valid |
| Delhi → Jaipur | 2025-12-15 | 05:00 · 101.1 | 09:00 · 0.0 | 10:00 · 0.0 | +3:32 | 23:00 (-1d) · 0.0 | -7:06 | 06:30 · 75.8 | +1:15 | valid |
| Amritsar → Delhi | 2025-12-15 | 05:00 · 0.0 | 09:00 · 0.0 | 09:30 · 0.0 | +3:57 | 23:00 (-1d) · 0.0 | -6:09 | 06:30 · 0.0 | +1:25 | valid |
| Kanpur → Varanasi | 2025-12-15 | 05:00 · 0.0 | 09:00 · 0.0 | 08:30 · 0.0 | +2:51 | 23:00 (-1d) · 0.0 | -6:32 | 06:30 · 0.0 | +1:17 | valid |
| Patna → Varanasi | 2025-12-15 | 05:00 · 0.0 | 09:00 · 0.0 | 08:30 · 0.0 | +3:11 | 23:00 (-1d) · 0.0 | -6:18 | 06:00 · 0.0 | +0:51 | valid |
| Delhi → Lucknow | 2025-12-19 | 05:00 · 223.2 | 09:00 · 0.0 | 10:30 · 0.0 | +2:36 | 08:00 · 101.4 | +1:23 | 08:00 · 101.4 | +1:23 | valid |
| Noida → Gurugram | 2025-12-19 | 07:00 · 14.4 | 09:00 · 4.8 | 10:30 · 0.0 | +3:06 | 01:00 · 0.0 | -6:22 | 07:00 · 14.4 | 0:00 | valid |
| Delhi → Agra | 2025-12-19 | 06:00 · 25.5 | 09:00 · 0.0 | 10:00 · 0.0 | +3:11 | 08:00 · 0.0 | +1:27 | 08:00 · 0.0 | +1:27 | valid |
| Delhi → Chandigarh | 2025-12-19 | 05:00 · 32.4 | 09:00 · 54.0 | 10:30 · 0.0 | +4:25 | 00:00 · 0.0 | -5:19 | 05:00 · 32.4 | 0:00 | valid |
| Delhi → Jaipur | 2025-12-19 | 05:00 · 0.0 | 09:00 · 25.3 | 10:00 · 0.0 | +4:44 | 23:00 (-1d) · 0.0 | -6:12 | 06:30 · 0.0 | +1:25 | valid |
| Amritsar → Delhi | 2025-12-19 | 05:00 · 203.7 | 09:00 · 106.7 | 11:00 · 29.1 | +3:53 | 23:00 (-1d) · 97.0 | -6:03 | 07:00 · 145.5 | +1:18 | valid |
| Kanpur → Varanasi | 2025-12-19 | 05:00 · 224.8 | 09:00 · 79.8 | 10:30 · 29.0 | +3:05 | 23:00 (-1d) · 72.5 | -6:35 | 07:30 · 137.8 | +1:20 | valid |
| Patna → Varanasi | 2025-12-19 | 05:00 · 70.2 | 09:00 · 0.0 | 09:30 · 0.0 | +2:48 | 23:00 (-1d) · 0.0 | -7:22 | 07:30 · 25.1 | +1:17 | valid |
| Delhi → Lucknow | 2025-12-23 | 05:00 · 60.9 | 09:00 · 0.0 | 09:30 · 0.0 | +2:59 | 00:00 · 0.0 | -5:16 | 06:00 · 50.7 | +0:33 | valid |
| Noida → Gurugram | 2025-12-23 | 07:00 · 14.4 | 09:00 · 4.8 | 10:30 · 0.0 | +3:00 | 01:00 · 4.8 | -6:23 | 08:30 · 14.4 | +1:25 | valid |
| Delhi → Agra | 2025-12-23 | 06:00 · 142.9 | 09:00 · 40.8 | 10:30 · 0.0 | +2:36 | 07:30 · 97.0 | +1:15 | 07:30 · 97.0 | +1:15 | valid |
| Delhi → Chandigarh | 2025-12-23 | 05:00 · 54.0 | 09:00 · 21.6 | 10:30 · 0.0 | +4:43 | 23:30 (-1d) · 10.8 | -5:34 | 05:00 · 54.0 | 0:00 | valid |
| Delhi → Jaipur | 2025-12-23 | 05:00 · 63.2 | 09:00 · 0.0 | 10:00 · 0.0 | +3:44 | 23:00 (-1d) · 0.0 | -6:41 | 06:30 · 44.2 | +1:11 | valid |
| Amritsar → Delhi | 2025-12-23 | 05:00 · 0.0 | 09:00 · 67.9 | 05:00 · 0.0 | 0:00 | 05:00 · 0.0 | 0:00 | 05:00 · 0.0 | 0:00 | valid |
| Kanpur → Varanasi | 2025-12-23 | 05:00 · 14.5 | 09:00 · 21.8 | 10:30 · 0.0 | +4:23 | 06:00 · 0.0 | +0:39 | 06:00 · 0.0 | +0:39 | valid |
| Patna → Varanasi | 2025-12-23 | 05:00 · 0.0 | 09:00 · 0.0 | 08:30 · 0.0 | +2:56 | 06:30 · 0.0 | +1:10 | 06:30 · 0.0 | +1:10 | valid |
| Delhi → Lucknow | 2025-12-27 | 05:00 · 182.6 | 09:00 · 0.0 | 10:00 · 0.0 | +2:35 | 07:30 · 81.2 | +1:24 | 07:30 · 81.2 | +1:24 | valid |
| Noida → Gurugram | 2025-12-27 | 07:00 · 14.4 | 09:00 · 0.0 | 10:30 · 0.0 | +3:00 | 03:30 · 0.0 | -3:57 | 08:30 · 14.4 | +1:25 | valid |
| Delhi → Agra | 2025-12-27 | 06:00 · 0.0 | 09:00 · 0.0 | 10:30 · 0.0 | +4:06 | 00:30 · 0.0 | -5:54 | 07:30 · 0.0 | +1:20 | valid |
| Delhi → Chandigarh | 2025-12-27 | 05:00 · 75.6 | 09:00 · 32.4 | 10:30 · 0.0 | +3:57 | 23:00 (-1d) · 10.8 | -6:38 | 06:30 · 64.8 | +1:13 | valid |
| Delhi → Jaipur | 2025-12-27 | 05:00 · 0.0 | 09:00 · 0.0 | 00:30 · 0.0 | -4:38 | 00:30 · 0.0 | -4:38 | 05:00 · 0.0 | 0:00 | valid |
| Amritsar → Delhi | 2025-12-27 | 05:00 · 203.7 | 09:00 · 106.7 | 11:00 · 0.0 | +3:37 | 23:00 (-1d) · 38.8 | -6:46 | 07:00 · 135.8 | +1:18 | valid |
| Kanpur → Varanasi | 2025-12-27 | 05:00 · 116.0 | 09:00 · 14.5 | 09:30 · 0.0 | +2:34 | 23:00 (-1d) · 0.0 | -7:33 | 08:00 · 14.5 | +1:29 | valid |
| Patna → Varanasi | 2025-12-27 | 05:00 · 15.0 | 09:00 · 0.0 | 08:30 · 0.0 | +2:51 | 23:00 (-1d) · 0.0 | -6:31 | 06:30 · 0.0 | +1:06 | valid |
| Delhi → Lucknow | 2025-12-30 | 05:00 · 253.6 | 09:00 · 71.0 | 10:30 · 0.0 | +2:34 | 08:00 · 111.6 | +1:27 | 08:00 · 111.6 | +1:27 | valid |
| Noida → Gurugram | 2025-12-30 | 07:00 · 38.3 | 09:00 · 14.4 | 11:00 · 0.0 | +3:14 | 01:00 · 0.0 | -6:44 | 08:30 · 33.5 | +1:25 | valid |
| Delhi → Agra | 2025-12-30 | 06:00 · 204.1 | 09:00 · 66.3 | 10:30 · 0.0 | +1:56 | 09:30 · 30.6 | +1:25 | 09:30 · 30.6 | +1:25 | valid |
| Delhi → Chandigarh | 2025-12-30 | 05:00 · 210.6 | 09:00 · 91.8 | 11:00 · 0.0 | +3:26 | 23:00 (-1d) · 10.8 | -7:40 | 07:30 · 124.2 | +1:24 | valid |
| Delhi → Jaipur | 2025-12-30 | 05:00 · 208.5 | 09:00 · 31.6 | 10:30 · 0.0 | +2:54 | 23:00 (-1d) · 113.8 | -6:54 | 07:00 · 158.0 | +1:23 | valid |
| Amritsar → Delhi | 2025-12-30 | 05:00 · 242.5 | 09:00 · 67.9 | 11:00 · 9.7 | +3:12 | 08:00 · 106.7 | +1:21 | 08:00 · 106.7 | +1:21 | valid |
| Kanpur → Varanasi | 2025-12-30 | 05:00 · 224.8 | 09:00 · 65.3 | 10:30 · 0.0 | +2:46 | 23:00 (-1d) · 123.3 | -6:20 | 07:30 · 137.8 | +1:21 | valid |
| Patna → Varanasi | 2025-12-30 | 05:00 · 25.1 | 09:00 · 0.0 | 08:30 · 0.0 | +2:36 | 23:00 (-1d) · 0.0 | -6:28 | 05:30 · 15.0 | +0:28 | valid |
| Delhi → Lucknow | 2026-01-04 | 05:00 · 81.2 | 09:00 · 20.3 | 09:30 · 0.0 | +2:42 | 23:00 (-1d) · 20.3 | -6:37 | 07:30 · 40.6 | +1:28 | valid |
| Noida → Gurugram | 2026-01-04 | 07:00 · 0.0 | 09:00 · 0.0 | 08:30 · 0.0 | +1:19 | 08:30 · 0.0 | +1:19 | 08:30 · 0.0 | +1:19 | valid |
| Delhi → Agra | 2026-01-04 | 06:00 · 107.2 | 09:00 · 0.0 | 10:30 · 0.0 | +2:58 | 00:00 · 0.0 | -7:08 | 08:30 · 10.2 | +1:21 | valid |
| Delhi → Chandigarh | 2026-01-04 | 05:00 · 108.0 | 09:00 · 0.0 | 09:30 · 0.0 | +2:30 | 08:00 · 0.0 | +1:13 | 08:00 · 0.0 | +1:13 | valid |
| Delhi → Jaipur | 2026-01-04 | 05:00 · 0.0 | 09:00 · 0.0 | 08:30 · 0.0 | +2:58 | 23:00 (-1d) · 0.0 | -6:29 | 06:30 · 0.0 | +1:18 | valid |
| Amritsar → Delhi | 2026-01-04 | 05:00 · 242.5 | 09:00 · 106.7 | 11:00 · 29.1 | +3:25 | 07:30 · 126.1 | +1:07 | 07:30 · 126.1 | +1:07 | valid |
| Kanpur → Varanasi | 2026-01-04 | 05:00 · 14.5 | 09:00 · 0.0 | 08:30 · 0.0 | +2:45 | 06:30 · 0.0 | +1:05 | 06:30 · 0.0 | +1:05 | valid |
| Patna → Varanasi | 2026-01-04 | 05:00 · 0.0 | 09:00 · 0.0 | 08:30 · 0.0 | +2:52 | 01:30 · 0.0 | -3:55 | 06:30 · 0.0 | +1:11 | valid |
| Delhi → Lucknow | 2026-01-09 | 05:00 · 253.6 | 09:00 · 50.7 | 11:00 · 0.0 | +2:46 | 08:00 · 111.6 | +1:17 | 08:00 · 111.6 | +1:17 | valid |
| Noida → Gurugram | 2026-01-09 | 07:00 · 38.3 | 09:00 · 14.4 | 10:00 · 0.0 | +2:14 | 01:00 · 0.0 | -6:30 | 08:30 · 23.9 | +1:20 | valid |
| Delhi → Agra | 2026-01-09 | 06:00 · 168.4 | 09:00 · 45.9 | 10:30 · 0.0 | +2:16 | 08:30 · 66.3 | +1:18 | 08:30 · 66.3 | +1:18 | valid |
| Delhi → Chandigarh | 2026-01-09 | 05:00 · 210.6 | 09:00 · 48.6 | 10:30 · 0.0 | +2:51 | 07:00 · 156.6 | +1:22 | 07:00 · 156.6 | +1:22 | valid |
| Delhi → Jaipur | 2026-01-09 | 05:00 · 107.4 | 09:00 · 31.6 | 10:30 · 0.0 | +3:53 | 00:00 · 0.0 | -6:03 | 05:30 · 94.8 | +0:25 | valid |
| Amritsar → Delhi | 2026-01-09 | 05:00 · 242.5 | 09:00 · 48.5 | 11:00 · 0.0 | +3:01 | 08:00 · 106.7 | +1:27 | 08:00 · 106.7 | +1:27 | valid |
| Kanpur → Varanasi | 2026-01-09 | 05:00 · 239.3 | 09:00 · 65.3 | 10:30 · 0.0 | +2:36 | 08:00 · 108.8 | +1:23 | 08:00 · 108.8 | +1:23 | valid |
| Patna → Varanasi | 2026-01-09 | 05:00 · 225.6 | 09:00 · 25.1 | 10:30 · 0.0 | +2:41 | 08:00 · 85.2 | +1:21 | 08:00 · 85.2 | +1:21 | valid |
| Delhi → Lucknow | 2026-01-15 | 05:00 · 142.0 | 09:00 · 50.7 | 10:30 · 0.0 | +3:35 | 23:00 (-1d) · 0.0 | -7:40 | 05:00 · 142.0 | 0:00 | valid |
| Noida → Gurugram | 2026-01-15 | 07:00 · 38.3 | 09:00 · 28.7 | 11:30 · 0.0 | +3:44 | 01:30 · 0.0 | -6:15 | 08:00 · 28.7 | +0:53 | valid |
| Delhi → Agra | 2026-01-15 | 06:00 · 5.1 | 09:00 · 25.5 | 02:00 · 0.0 | -4:41 | 02:00 · 0.0 | -4:41 | 06:00 · 5.1 | 0:00 | valid |
| Delhi → Chandigarh | 2026-01-15 | 05:00 · 162.0 | 09:00 · 70.2 | 10:30 · 0.0 | +3:13 | 23:00 (-1d) · 86.4 | -6:48 | 07:00 · 124.2 | +1:21 | valid |
| Delhi → Jaipur | 2026-01-15 | 05:00 · 25.3 | 09:00 · 31.6 | 10:30 · 0.0 | +4:54 | 03:00 · 0.0 | -2:28 | 05:30 · 19.0 | +0:29 | valid |
| Amritsar → Delhi | 2026-01-15 | 05:00 · 223.1 | 09:00 · 67.9 | 11:00 · 29.1 | +3:27 | 08:00 · 106.7 | +1:25 | 08:00 · 106.7 | +1:25 | valid |
| Kanpur → Varanasi | 2026-01-15 | 05:00 · 43.5 | 09:00 · 0.0 | 08:30 · 0.0 | +2:19 | 23:00 (-1d) · 0.0 | -7:10 | 07:00 · 0.0 | +1:11 | valid |
| Patna → Varanasi | 2026-01-15 | 05:00 · 0.0 | 09:00 · 0.0 | 06:30 · 0.0 | +1:21 | 06:30 · 0.0 | +1:21 | 06:30 · 0.0 | +1:21 | valid |
| Delhi → Lucknow | 2026-01-21 | 05:00 · 0.0 | 09:00 · 0.0 | 05:30 · 0.0 | +0:27 | 05:30 · 0.0 | +0:27 | 05:30 · 0.0 | +0:27 | valid |
| Noida → Gurugram | 2026-01-21 | 07:00 · 14.4 | 09:00 · 0.0 | 10:00 · 0.0 | +2:36 | 01:30 · 0.0 | -5:54 | 08:30 · 4.8 | +1:17 | valid |
| Delhi → Agra | 2026-01-21 | 06:00 · 0.0 | 09:00 · 0.0 | 02:30 · 0.0 | -3:51 | 02:30 · 0.0 | -3:51 | 07:30 · 0.0 | +1:23 | valid |
| Delhi → Chandigarh | 2026-01-21 | 05:00 · 0.0 | 09:00 · 0.0 | 08:30 · 0.0 | +3:17 | 23:00 (-1d) · 0.0 | -6:13 | 05:00 · 0.0 | 0:00 | valid |
| Delhi → Jaipur | 2026-01-21 | 05:00 · 0.0 | 09:00 · 0.0 | 01:30 · 0.0 | -3:37 | 01:30 · 0.0 | -3:37 | 05:00 · 0.0 | 0:00 | valid |
| Amritsar → Delhi | 2026-01-21 | 05:00 · 116.4 | 09:00 · 48.5 | 23:30 (-1d) · 0.0 | -7:11 | 23:30 (-1d) · 0.0 | -7:11 | 05:00 · 116.4 | 0:00 | valid |
| Kanpur → Varanasi | 2026-01-21 | 05:00 · 0.0 | 09:00 · 0.0 | 06:00 · 0.0 | +0:56 | 06:00 · 0.0 | +0:56 | 06:00 · 0.0 | +0:56 | valid |
| Patna → Varanasi | 2026-01-21 | 05:00 · 0.0 | 09:00 · 0.0 | 07:30 · 0.0 | +2:18 | 00:00 · 0.0 | -5:12 | 06:30 · 0.0 | +1:23 | valid |
| Delhi → Lucknow | 2026-02-11 | 05:00 · 0.0 | 09:00 · 0.0 | 07:30 · 0.0 | +2:18 | 00:00 · 0.0 | -5:11 | 06:30 · 0.0 | +1:21 | valid |
| Noida → Gurugram | 2026-02-11 | 07:00 · 0.0 | 09:00 · 0.0 | 07:00 · 0.0 | 0:00 | 07:00 · 0.0 | 0:00 | 07:00 · 0.0 | 0:00 | valid |
| Delhi → Agra | 2026-02-11 | 06:00 · 0.0 | 09:00 · 0.0 | 08:00 · 0.0 | +1:51 | 03:30 · 0.0 | -2:39 | 07:30 · 0.0 | +1:22 | valid |
| Delhi → Chandigarh | 2026-02-11 | 05:00 · 0.0 | 09:00 · 0.0 | 04:00 · 0.0 | -1:04 | 04:00 · 0.0 | -1:04 | 05:30 · 0.0 | +0:28 | valid |
| Delhi → Jaipur | 2026-02-11 | 05:00 · 0.0 | 09:00 · 0.0 | 08:00 · 0.0 | +2:50 | 00:30 · 0.0 | -4:40 | 06:30 · 0.0 | +1:29 | valid |
| Amritsar → Delhi | 2026-02-11 | 05:00 · 0.0 | 09:00 · 0.0 | 07:00 · 0.0 | +1:54 | 00:30 · 0.0 | -4:36 | 06:30 · 0.0 | +1:25 | valid |
| Kanpur → Varanasi | 2026-02-11 | 05:00 · 0.0 | 09:00 · 0.0 | 03:00 · 0.0 | -2:12 | 03:00 · 0.0 | -2:12 | 05:30 · 0.0 | +0:27 | valid |
| Patna → Varanasi | 2026-02-11 | 05:00 · 0.0 | 09:00 · 0.0 | 05:00 · 0.0 | 0:00 | 05:00 · 0.0 | 0:00 | 05:00 · 0.0 | 0:00 | valid |

### By trip morning

Dense km totals per strategy.

| Trip morning | Valid routes | A with dense fog | A | B | C | D | D-late |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2025-12-15 | 8 | 4 | 253.9 | 82.8 | 0.0 | 97.0 | 228.6 |
| 2025-12-19 | 8 | 7 | 794.2 | 270.6 | 58.1 | 270.9 | 456.6 |
| 2025-12-23 | 8 | 6 | 349.9 | 156.9 | 0.0 | 112.6 | 260.3 |
| 2025-12-27 | 8 | 6 | 607.3 | 153.6 | 0.0 | 130.8 | 310.7 |
| 2025-12-30 | 8 | 8 | 1407.5 | 408.3 | 9.7 | 496.8 | 717.4 |
| 2026-01-04 | 8 | 5 | 553.4 | 127.0 | 29.1 | 146.4 | 176.9 |
| 2026-01-09 | 8 | 8 | 1485.7 | 330.1 | 0.0 | 635.2 | 753.9 |
| 2026-01-15 | 8 | 7 | 639.3 | 274.6 | 29.1 | 193.1 | 425.7 |
| 2026-01-21 | 8 | 2 | 130.8 | 48.5 | 0.0 | 0.0 | 121.2 |
| 2026-02-11 | 8 | 0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |

### By route

| Route | Valid dates | A with dense fog | A | B | C | D | D-late | Median arrival C | Median arrival D |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Delhi → Lucknow | 10 | 7 | 1197.1 | 192.7 | 0.0 | 426.1 | 639.1 | +2:39 | +0:47 |
| Noida → Gurugram | 10 | 8 | 186.9 | 67.1 | 0.0 | 4.8 | 148.5 | +2:51 | -6:04 |
| Delhi → Agra | 10 | 7 | 780.8 | 239.7 | 0.0 | 290.9 | 336.8 | +2:26 | -3:15 |
| Delhi → Chandigarh | 10 | 8 | 864.0 | 340.2 | 0.0 | 275.4 | 567.0 | +3:22 | -5:53 |
| Delhi → Jaipur | 10 | 5 | 505.5 | 120.1 | 0.0 | 113.8 | 391.8 | +3:15 | -6:07 |
| Amritsar → Delhi | 10 | 7 | 1474.4 | 620.8 | 97.0 | 582.0 | 843.9 | +3:19 | -2:18 |
| Kanpur → Varanasi | 10 | 7 | 877.4 | 246.7 | 29.0 | 304.6 | 398.9 | +2:41 | -4:16 |
| Patna → Varanasi | 10 | 4 | 335.9 | 25.1 | 0.0 | 85.2 | 125.3 | +2:45 | -4:33 |

### Incomplete and failed route-dates

None.

### Checks on the API output

- Re-driving all 2000 scored departures from the raw hourly grid in each response (at the cruising speed implied by the preferred drive): 21 differed in at least one stretch's fog level, 14 differed by more than 0.5 km of dense fog, and arrival times agreed within 10 min. Every differing level was read within 2 s of an hour boundary of the forecast grid, where the rounded inputs in the response (checkpoint km to 0.1 km) can tip a lookup into the neighbouring hour; the later stretches of those drives then diverge.
- Dense and moderate-or-worse km re-added from each departure's per-stretch levels: 0 mismatches over 0.5 km. Exposure re-added with the weights above: 0 mismatches over 0.5.
- FogWindow's pick re-derived from the scored departures with the documented rule (least dense fog, then lowest exposure, then nearest the preferred time, then earliest arrival, then earliest departure) matched the API's pick on 80 of 80 (100%) route-dates.
- Scored road length as a share of the router's distance: median 100% (range 100% to 100%).
- The API's own DynamoDB cache state for the weather grid, per valid route-date: hit 80.
- Response fields seen: trip fields [allFogKm, arrive, clearKm, complete, coverage, denseKm, denseOnlyKm, depart, durationMin, exposure, fogDelayMin, fogKm, levels, meetsDeadline, moderateKm, offsets, shallowKm, slackMin, stretches, unknownKm, veryDenseKm], newer fields [allFogKm, shallowKm, complete, recommendations] in 80 responses.
- Responses fetched between 2026-12-20T23:42:59.608Z and 2026-12-20T23:47:02.436Z (UTC).
- Requests made: 80 in total over all runs (budget 90); by HTTP status: 200 x80.

<!-- END GENERATED RESULTS -->

## What the results show

The numbers are from the generated block above, for this run. They describe FogWindow's model on archived model data.

1. **When the preferred time met dense fog, FogWindow's pick had less of it in the model, by leaving later.** C had fewer dense km than A on all 53 route-dates where A met dense fog. Across all 80 route-dates, dense km fell from 6222.0 to 126.0. The cost is time: C left later than A on 70 of 80 route-dates (a median 4 h 30 min later on those), earlier on 7 and at the same time on 3, and over all 80 it arrived a median 2 h 51 min later (from 7 h 11 min earlier to 4 h 54 min later).
2. **The 09:00 rule of thumb gets part of the way at a similar arrival cost.** Leaving at 09:00 cut dense km from 6222.0 to 1852.4 and arrived a median 2 h 44 min after A (at most 4 h 26 min), close to C's 2 h 51 min. It had less dense fog than A on 48 route-dates and more on 7. It still met dense fog on 39 of 80 route-dates, including 37 of the 53 where A did, and on 2 of the 27 where A had none. C had fewer dense km than B on those 39 route-dates and never more.
3. **Arriving close to the planned time and avoiding dense fog rarely went together.** With arrival capped at A + 90 min, D cut dense km to 2082.8, mostly by leaving earlier. D left earlier than A on 53 of 80 route-dates (35 of them with dense fog at A), a median 6 hours earlier on those, and 29 of its 80 picks were the first departure in the window, 6 hours before A (23:00 the evening before for a 05:00 plan). Those night departures have less dense fog in the archived model data; whether the road would really be clear then is not tested here. Without earlier departures, D-late cut dense km to 3451.3, had less dense fog than A on 42 of the 53 foggy route-dates and arrived a median 1 h 17 min later. On the other 11, no later departure that arrived within the 90 minutes had less dense fog.
4. **The exposure score also moves departures for light fog.** On the 27 route-dates where A had no dense fog, C still moved the departure on 24, arriving a median 1 h 54 min later, to avoid shallow or moderate fog, and met dense fog on none of them.
5. **C still met dense fog on 5 of 80 route-dates, and never more than A.** Four were Amritsar → Delhi (trip mornings 19 December 2025, 30 December 2025, 4 January and 15 January 2026) and one Kanpur → Varanasi (19 December 2025). In each, the pick had far less dense fog than A (29.1, 9.7, 29.1 and 29.1 km against 203.7, 242.5, 242.5 and 223.1 km on the Amritsar → Delhi mornings, and 29.0 km against 224.8 km on the Kanpur morning). The four Amritsar → Delhi picks were 11:00, the last departure in the ±6 h window, so the window limited the result there. The run before the upgrade found one route-date, Amritsar → Delhi on 23 December 2025, where the pick had more dense fog than the preferred time: 19.4 km at 11:00 against none at 05:00. That version of the rule compared exposure first, with a 5% near-tie band. Ranking dense fog first removed that case: in this run the pick on that route-date was the preferred 05:00 itself, with no dense fog (48.5 km moderate, 116.4 km shallow).
6. **The app's featured night reproduces.** The three "real nights" cards (30 December 2025) match the deployed API's replay: Delhi → Lucknow 05:00 met 253.6 km of dense fog and 10:30 none (16:07:56 arrival, which the app shows as 4:08 pm because it rounds arrivals up), 2 h 34 min later; Delhi → Agra 06:00 met 204.1 km and 10:30 none, 1 h 56 min later; Noida → Gurugram 07:00 met 38.3 km and 11:00 none, with no fog of any level on that drive, 3 h 14 min later. That was one of the two foggiest mornings in the sample: A met 1407.5 dense km across the eight routes, and 1485.7 km on 9 January 2026. On 11 February 2026 no route met dense fog at the preferred time, and on 21 January 2026 two did.
7. **The API's arithmetic checks out.** Re-driving all 2000 departures from the raw grid in each response reproduced the API's fog level on every stretch for 1979 of them. The 21 others differed in at least one stretch, each read within 2 s of an hour boundary, which the rounded checkpoint km in the response can tip either way (14 of them by more than 0.5 km of dense fog; arrival times agreed within 10 min). Km per fog band and the exposure score, re-added from the per-stretch levels, matched on all 2000. Re-applying the documented pick rule reproduced FogWindow's pick on all 80 route-dates. The scored road length was 100% of OSRM's distance on every route-date.

## Limitations

- **Archived model data, not observations.** Open-Meteo's Historical Forecast API stitches successive model runs together, so each hour comes from a recent run at a short lead time. A replay is a simulation on archived model data. It is not observed conditions, and it is not what a forecast issued at 18:00 the evening before would have shown: a real evening forecast has a longer lead time and usually more error.
- **No station observations.** Nothing here is checked against IMD or airport visibility reports, expressway sensors or crash data, so the evaluation cannot say whether dense fog actually occurred where and when the model put it. Weather models are known to under-forecast radiation fog. FogWindow's humidity uplift is meant to offset that, and it is untested here.
- **Small sample.** 8 routes on 10 mornings. Several routes share the Delhi region and the same weather, so route-dates are not independent. The dates were chosen by hand to span foggy and clearer mornings, so the shares below are not how often fog happens in a season.
- **The heuristics drive the numbers.** Speed factors and exposure weights are FogWindow's own assumptions. Different values would change arrival times, and with them which stretches are reached in fog, and which departure is picked.
- **C is ranked on the measure it is scored on.** The pick rule ranks departures by dense km first, and this evaluation reports dense km, so C having less dense fog than A is expected by construction in the same model. It shows how much the rule can avoid and what it costs in arrival time, not independent evidence that the avoided fog was real.
- **The alternatives are simplifications.** B applies one rule of thumb to every route, though its source gives it for Delhi → Lucknow. D's 90-minute tolerance is an assumption, and D is not an app feature. None of A to D accounts for night driving, rest stops, traffic, tolls or road closures.
- **The window limits the picks.** Only departures within ±6 hours of the preferred time, every 30 minutes, were scored. 8 of C's 80 picks were the last departure in the window, including four of the five that still met dense fog, and 29 of D's were the first. A wider window could change both.
- **One model output per route-date, cached.** The API caches each replay's weather grid in DynamoDB for 30 days. All 80 grids came from that cache in this run, so they were computed by earlier requests, not by these. The grids contain fog levels, so a grid stored by an earlier deployment would carry that deployment's level rules; this was not checked. All 80 responses share one field set.
- **Route and place assumptions.** Each place name is the first Open-Meteo geocoding match in India, and each route is OSRM's fastest road route. The planner's base speed is OSRM's duration, before fog.

## Reproduce

```
node scripts/evaluate.mjs --offline   # recompute everything from eval/cache, no network
node scripts/evaluate.mjs             # fetch only the route-dates missing from the cache, then recompute
```

To start from scratch, move `eval/cache/` aside and run the script without `--offline`. The numbers can then differ if the deployed API, its cache or the upstream archive has changed.
