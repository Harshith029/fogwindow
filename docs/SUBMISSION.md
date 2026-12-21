# Submission text (copy into the Winter Hacks form)

**Project name:** FogWindow

**Tagline:** Leave when the fog lifts on your route.

**Short description (1–2 lines):**
FogWindow tells drivers in North India's winter fog belt when to set off so they don't drive into dense fog, from a 40 km office commute to a 500 km highway trip. It checks the forecast fog at every stretch of the route at the hour you'll actually reach it, and recommends the departure with the least forecast fog, or the least foggy one that still arrives by your deadline.

**Who it's for and why this season:**
Anyone on North India's roads from December to February: office commuters and school buses every morning, families going home for weddings and holidays, bus operators and truckers. On the foggy morning of 30 Dec 2025, a 7 AM Noida → Gurugram commute ran through dense fog for all 38 km; FogWindow would have said 11:00 AM, with no fog at all. Dense fog causes deadly pile-ups on the Yamuna and Agra–Lucknow expressways every winter, and the best advice drivers get today is a rule of thumb like "leave after 9 am". Fog lifts at different times in different districts, so a 500 km drive crosses several fog banks at different hours. FogWindow plans around that.

**What it does:**
Enter From, To, when you plan to leave, how flexible you are and, optionally, a time you must arrive by. FogWindow routes the drive over OpenStreetMap roads, places a check-point every ~20 km, pulls the hourly visibility, humidity and wind forecast for each, converts it to IMD fog categories, and simulates the drive for every departure in your window (slowing down in fog). It ranks the starts by dense fog first and shows a plain verdict ("Leave at 10:30 am instead of 5:00 am": dense fog goes from 254 km to 0 km), cards comparing your plan with the recommended start, a plain-language "why", a slider that moves the fog chart, map and fog timeline together, and seven what-if checks (fog lingering longer, slower driving, a break, a late start) that show how robust the pick is. With "arrive by 3 PM" on the same night it picks 7:30 AM: 132 km of dense fog instead of 254, arriving 2:45 PM, while the "leave after 9" rule still meets 71 km and arrives late. Replay mode re-runs a real foggy night (29–30 Dec 2025) from the archived forecast.

**Does it hold up:**
We replayed 8 routes on 10 winter mornings (2,000 departures) from archived forecasts. The planned start met dense fog on 53 of 80 trips; FogWindow's pick cut that dense fog by 98% (6,222 km to 126 km), arriving a median 2 h 51 min later. This is archived model data, not observed fog; the method and every case are in `docs/EVALUATION.md`.

**How it uses AWS:**
Serverless on AWS in Mumbai (ap-south-1): Amazon API Gateway (HTTP API, throttled at 10 requests/s) → AWS Lambda (Node.js 22 on arm64 Graviton), which plans trips and serves the web app → Amazon DynamoDB as a read-through cache with TTL for routes, places and forecasts. A cold request on a new road took 1.3 s in Lambda; the same request again, served from DynamoDB, took 27 ms. The whole stack is one AWS CloudFormation template (SAM transform) with a least-privilege IAM role, deployed with one script. Logs go to Amazon CloudWatch.

**Data:** forecasts from Open-Meteo (CC BY 4.0), routing by OSRM on OpenStreetMap data (© OpenStreetMap contributors, ODbL).

**Links:**
- Live app: https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com
- Repo: https://github.com/Harshith029/fogwindow
- Demo video: (paste)
