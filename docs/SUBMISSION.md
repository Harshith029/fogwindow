# Submission text (copy into the Winter Hacks form)

**Project name:** FogWindow

**Tagline:** Leave when the fog lifts on your route.

**Short description (1–2 lines):**
FogWindow tells drivers in North India's winter fog belt when to set off so they don't drive into dense fog, from a 40 km office commute to a 500 km highway trip. It checks the forecast fog at every stretch of the route at the hour you'll actually reach it, and recommends the safest departure time.

**Who it's for and why this season:**
Anyone on North India's roads from December to February: office commuters and school buses every morning, families going home for weddings and holidays, bus operators and truckers. On the foggy morning of 30 Dec 2025, a 7 AM Noida → Gurugram commute ran through dense fog for all 38 km; FogWindow would have said 10:30 AM. Dense fog causes deadly pile-ups on the Yamuna and Agra–Lucknow expressways every winter, and the best advice drivers get today is a rule of thumb like "leave after 9 am". Fog lifts at different times in different districts, so a 500 km drive crosses several fog banks at different hours. FogWindow plans around that.

**What it does:**
Enter From, To, when you plan to leave and how flexible you are. FogWindow routes the drive over OpenStreetMap roads, places a check-point every ~20 km, pulls the hourly visibility, humidity and wind forecast for each, converts it to IMD fog categories, and simulates the drive for every departure in your window (slowing down in fog). It shows a plain verdict ("Leave at 10:30 am instead of 5:00 am: dense fog drops from 253 km to 0 km"), a bar for every departure time, a time-and-distance fog chart with your drive drawn through the fog banks, and a map coloured by fog. Replay mode re-runs a real foggy night (29–30 Dec 2025) from the archived forecast.

**How it uses AWS:**
Serverless on AWS: Amazon API Gateway (HTTP API, throttled) → AWS Lambda (Node.js 22, arm64), which plans trips and serves the web app → Amazon DynamoDB as a read-through cache with TTL for routes, geocoding and forecasts. The whole stack is one AWS CloudFormation template (SAM transform) with a least-privilege IAM role, deployed with one script. Logs go to Amazon CloudWatch.

**Links:**
- Live app: https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com
- Repo: https://github.com/Harshith029/fogwindow
- Demo video: (paste)
