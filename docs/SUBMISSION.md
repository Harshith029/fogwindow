# Submission text (Winter Hacks 2026 form)

The project answers as entered in the form. Replay figures are modelled from archived forecasts, not observed road conditions; every number can be checked in the live app or in [`EVALUATION.md`](EVALUATION.md).

**Project title:** FogWindow

**Tagline:** Leave when the fog lifts, on your route.

**Links:** live app https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com · code https://github.com/Harshith029/fogwindow

## What does your project do?

```text
FogWindow tells drivers in North India's winter fog belt when to leave, so they meet the least dense fog at the hour they actually reach each stretch of road. From a 38 km office commute to a 487 km highway trip, it replaces "leave after 9 am" guesswork with a planned start.

TRY IT IN 10 SECONDS (opens the wedding example below)
https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/?from=Delhi&to=Lucknow&day=tomorrow&leave=05%3A00&flex=6&mode=replay&replayDate=2025-12-29&arriveBy=15%3A00

THE PROBLEM
From December to February, dense fog settles over the plains from Punjab to Bihar, and fog pile-ups on expressways such as the Agra–Lucknow make headlines every winter. The best advice drivers get is a rule of thumb: "leave after 9 am". But fog doesn't lift everywhere at once. A 500 km drive crosses several fog banks that clear at different hours, and a weather app shows the fog where you are now, not where you'll be at 7:40 am. No one answers the driver's real question: what will I meet on each stretch, at the hour I get there?

THE INSIGHT
Fog is a time-and-distance problem, not a map problem. So FogWindow simulates the drive itself, one start time at a time.

HOW IT WORKS
1. Enter From, To, your planned start (IST), how flexible you are (±2 to ±12 hours) and, optionally, the time you must arrive by, with a buffer.
2. FogWindow routes the drive over OpenStreetMap roads (OSRM) and places a checkpoint about every 20 km.
3. For each checkpoint it fetches the hourly visibility, humidity and wind forecast (Open-Meteo) and maps it to IMD fog levels: shallow, moderate, dense, very dense.
4. It simulates every start in your window, 30 minutes apart, slowing down in fog, so each stretch is checked at the hour you would reach it.
5. It ranks the starts by dense-fog km, then overall fog, then closeness to your plan. With a deadline it keeps only the starts that arrive on time, or says plainly that none can.
6. It stress-tests every start 7 ways: as forecast, fog lingering 30 or 60 minutes longer, driving 10% or 20% slower, a 20-minute break, and leaving 30 minutes late.
7. When another on-time start holds up better (on time in at least 5 of the 7 what-ifs, with at least 10 more minutes in hand), it shows both and asks: less fog or more time to spare?

WHAT YOU SEE
- A verdict labelled with the forecast it is based on. When there's a real trade-off, two starts side by side with equal weight: departure, arrival, dense fog, minutes to spare and how many of the 7 tested scenarios still meet your deadline, plus one sentence that states the trade.
- A bar for every start and a slider. The distance × time fog chart, the route map coloured by fog and the fog timeline all follow it.
- Cards for your plan, the least-fog start before your deadline, the start with more time to spare and the least-fog start overall. Tap one and the whole page shows that drive.
- "What if the day doesn't go to plan?": how the chosen start holds up under the 7 what-ifs.
- WhatsApp sharing with a link that reopens the exact drive and date, because trips in India are planned in family and office groups.
- Unknown stays unknown: if the forecast doesn't cover part of a drive, FogWindow says so instead of guessing.

REPLAY ESTIMATES: THE FOGGY MORNING OF 30 DEC 2025
Replay mode re-runs the archived forecast for that morning. These are modelled estimates, not observed road conditions.
- Delhi → Lucknow (487 km), a family driving to a 3 pm wedding. Leave at 5:00 am: 254 km of dense fog, arriving 1:34 pm. Leave at 10:30 am: no fog in the forecast, but you arrive at 4:08 pm, 2 h 34 min later, and miss the wedding. The "leave after 9" rule still meets 71 km of dense fog and arrives late, at 3:28 pm.
- Add "arrive by 3 pm" and FogWindow asks: less fog or more time to spare? 7:30 am meets 132 km of dense fog, about half, and arrives 2:46 pm, but only 2 of the 7 tested scenarios still make 3 pm (if fog lingers an hour longer, you arrive at 3:22 pm). 7:00 am arrives 2:24 pm and makes it in 5 of 7, for 20 km more dense fog. The family chooses, with the numbers in front of them.
- Noida → Gurugram commute: a 7:00 am start meets dense fog for all 38 km. FogWindow suggests 11:00 am, with no fog in the forecast, arriving 3 h 14 min later.

DOES IT HOLD UP?
We replayed 8 routes on 10 winter mornings (Dec 2025 to Feb 2026) through the live API: 2,000 departures. The planned start met dense fog on 53 of the 80 route-mornings, 6,222 km in all. Leaving at 9:00 still met it on 39, 1,852 km. FogWindow's pick met 126 km, 98% less than the planned start, and arrived a median 2 h 51 min later. The pick ranks dense fog first in the same forecast it is scored on, so this shows how much fog the ranking can avoid and what that costs in time, not observed fog. Method and every case: docs/EVALUATION.md in the repo.

TESTED
115 automated backend tests, 326 offline browser checks (every start time, card and shared link, with the layout checked at 11 screen widths from 320 to 1440 px) and 106 browser checks against the live site. Strict Content Security Policy, no sign-up.

LIMITS
Forecasts can be wrong and fog can form fast. Checkpoints are about 20 km apart on hourly data, and speeds in fog are planning assumptions. FogWindow is a planning aid, not a guarantee: always drive to the conditions you see.

NEXT
Morning fog alerts for a saved daily commute, Hindi, and fleet planning for bus and truck operators.

AI TOOLS
We used Claude Code for development and OpenAI Codex for testing and review. The demo uses Sarvam AI narration.

Live app: https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com
Code: https://github.com/Harshith029/fogwindow
Data: forecasts by Open-Meteo (CC BY 4.0); routing by OSRM on OpenStreetMap data (© OpenStreetMap contributors, ODbL).
```

## How did you use AWS in your project?

```text
FogWindow runs serverless on AWS in ap-south-1 (Mumbai), close to its users in North India. Every request takes one path:

Browser → Amazon API Gateway (HTTP API) → AWS Lambda (Graviton) → Amazon DynamoDB cache → OSRM and Open-Meteo only on a cache miss

AWS SERVICES
- Amazon API Gateway (HTTP API): the single public HTTPS endpoint. GET routes only, throttled at 10 requests/s with a burst of 20, so traffic can't run up a bill or overload the free data APIs we rely on.
- AWS Lambda (Node.js 22, arm64 Graviton, 512 MB, 29 s timeout): one function does all the work. It finds the places, routes the drive, places a checkpoint about every 20 km, fetches each checkpoint's hourly forecast, then simulates every start in the window and stress-tests each one 7 ways. For the default ±6 hour window that is 25 starts × 7 scenarios = 175 simulated drives per plan. The same function serves the web app, so the whole product is one URL with no separate hosting.
- Amazon DynamoDB (on-demand, Time to Live, encrypted at rest): a read-through cache. Places are kept 30 days, routes 7 days, live forecasts 30 minutes and archived replays 30 days, each expiring on its own. Every read also checks the expiry, so a stale forecast is never served, and if the cache fails the plan still runs.
- AWS IAM: a least-privilege role that can only call dynamodb:GetItem and dynamodb:PutItem on its one table.
- AWS CloudFormation: one 76-line template creates the API, function, table and role. One command deploys it and delete-stack removes everything.
- Amazon CloudWatch: Lambda logs, plus one structured JSON line per plan (route length, options scored, cache hits, latency).
- Amazon S3: one private bucket for the packaged function code.

MEASURED ON THE LIVE STACK (21 DEC 2026)
We sent the same request twice, Agra → Kanpur (280 km). The first, on a road nobody had asked about, missed both caches: 1,287 ms in Lambda. The second found the route and forecast in DynamoDB: 27 ms. Both figures are from the Lambda REPORT lines in CloudWatch Logs.

AWS OPEN SOURCE
- AWS SAM (Serverless Application Model): the template uses the SAM transform (AWS::Serverless::Function, AWS::Serverless::HttpApi), so the API, its routes, throttling and the IAM policy take a few lines each.
- AWS SDK for JavaScript v3 (@aws-sdk/client-dynamodb, @aws-sdk/lib-dynamodb): the Lambda's cache client, with short timeouts so a slow table never holds up a plan. It is built into the Node.js 22 runtime, so there is nothing to bundle.
- AWS CLI v2: packages and deploys the whole stack with one script, scripts/deploy.sh.

Everything is pay-per-request, with no servers and almost no idle cost; throttling and on-demand billing keep it well within our student credits.
```

## Feedback: what could be better

```text
1. Amazon API Gateway (HTTP API): HTTP APIs have no built-in response caching, which REST APIs do, so we built our own read-through cache in DynamoDB. The 30-second integration timeout also caps how long Lambda can spend calling routing and forecast APIs on a long route: we set Lambda to 29 s, gave every outside call a timeout and one retry inside that budget, and bounded the number of checkpoints. Optional caching on HTTP APIs would remove a whole layer for small apps like ours.

2. AWS CloudFormation with the SAM transform: `aws cloudformation package` needs an S3 bucket just to upload a small zip, one more resource to create, secure and remember to delete. When a first create fails, the stack sits in ROLLBACK_COMPLETE and can't be updated, so you must delete it and retry, and the real cause is often buried deep in the stack events. A clear root-cause message at the top of a failed deploy would save a lot of time.

3. Amazon DynamoDB TTL: expired items are deleted in the background, typically within a few days, not at the expiry time, so GetItem can still return an item that has already expired. We check the expiry in our own code on every read. It is documented but easy to miss; a read option that skips expired items would make TTL caches simpler and safer.

4. Amazon CloudWatch Logs: the log group Lambda creates defaults to "Never expire", and ours was created that way, so logs pile up unless you remember to set retention. A default such as 30 days would suit small projects and students on credits.

5. Billing visibility: on student credits it was hard to see what each service cost while we were building. Cost Explorer data can lag by up to a day, so we relied on throttling, on-demand pricing and TTL to stay safe instead of live numbers. A near-real-time cost view per service would help a lot.
```

## What we liked

```text
1. AWS Lambda on arm64 (Graviton) with Node.js 22: a lower price per millisecond than x86 for the same code, and the runtime ships the AWS SDK for JavaScript v3, so there is nothing to bundle. One function serves both the planning API and the web app, so we needed no separate hosting or CORS setup, and the whole product is one URL.

2. Amazon API Gateway HTTP API: simple and cheap. Throttling at 10 requests/s with a burst of 20 is two lines in the template, which protects our costs and the free data APIs we depend on. A single {proxy+} route lets one integration handle every path.

3. Amazon DynamoDB on-demand with TTL: no capacity planning and pay-per-request pricing make it an ideal key-value cache for places, routes and forecasts, and TTL lets each item expire on its own. On the live stack a cached plan took 27 ms in Lambda against 1,287 ms uncached.

4. AWS SAM on CloudFormation: a 76-line template describes the API, the function, the table and a least-privilege IAM policy (GetItem and PutItem on one table only). Deploying is one command and delete-stack removes everything, so the setup is reproducible and nothing is left running by accident.

5. Region ap-south-1 (Mumbai): low latency for our users in North India, with every service we needed available there.
```

Data: forecasts from Open-Meteo (CC BY 4.0); routing by OSRM on OpenStreetMap data (© OpenStreetMap contributors, ODbL).
