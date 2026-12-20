# FogWindow demo video script (target 2:45, hard limit 3:00)

Record the browser at 1280×720 or larger. Open the live URL in one tab. In a second tab have the AWS Console on the CloudFormation stack `fogwindow`, the Lambda function and the DynamoDB table. Speak slowly. Every line below is a real result FogWindow produced.

---

**0:00–0:20 · The moment**
*On screen: the FogWindow home page.*
> "It's 10 PM and you're driving your family from Delhi to Lucknow tomorrow for a wedding. Everyone says leave at 5 AM to beat the traffic. In late December that's exactly when dense fog sits on the expressways, and every year the headlines are the same: pile-ups in fog."

**0:20–0:40 · The problem**
> "The best advice drivers get is a rule of thumb, like 'leave after 9'. But fog doesn't lift everywhere at once. A 500 km drive crosses several fog banks, each at a different hour, and a weather app only shows the fog where you are right now."

**0:40–1:35 · The demo: a real foggy night (replay)**
*Click "Replay a real foggy night", keep Delhi → Lucknow, tomorrow 5:00, flexible 6 hours, click "Find my fog window".*
> "This replays the real archived forecast for the night of 29 December 2025. If you'd left at 5 AM, you'd have driven 253 kilometres in dense fog, over eight and a half hours on the road. FogWindow says leave at 10:30 instead: zero kilometres of fog, and only five and a half hours of driving, because fog slows you down."

*Point at the bars.*
> "Every bar is a departure time. Red means lots of fog on your route, green means little. You can see the fog lifting through the morning."

*Scroll to the chart.*
> "This is the part no weather app shows. Distance runs left to right, time runs down. The white patches are fog banks. The red dashed line is the 5 AM drive cutting straight through them. The green line is FogWindow's pick, passing under them."

*Click a 7:00 bar, then show the map.*
> "Pick any other time and the map colours each stretch by the fog you'd meet there."

*Click the "Noida → Gurugram" chip (replay still on).*
> "And this isn't only for road trips. That same morning, a 7 AM office commute from Noida to Gurugram ran through dense fog for all 38 kilometres. FogWindow would have said: leave at 10:30. Millions of people make trips like this every winter morning."

**1:35–2:00 · Live, for tomorrow**
*Switch to "Live forecast", click "Find my fog window".*
> "And this is the live forecast for tomorrow morning. Leaving at 5 means about 40 km of fog. FogWindow says 8:30 gets you a clear road."

**2:00–2:35 · Where AWS fits**
*Show the CloudFormation stack, then the Lambda, then DynamoDB items.*
> "FogWindow runs serverless on AWS. API Gateway takes the request and AWS Lambda does the work: it routes the trip over OpenStreetMap roads, places a check-point every 20 km, pulls the hourly visibility, humidity and wind forecast for each one, and simulates every departure in your window. DynamoDB caches routes and forecasts with a time-to-live, so repeat plans are instant. The whole stack is one CloudFormation template, with a least-privilege role and throttling to keep costs near zero."

**2:35–2:50 · Close**
> "Fog season runs into February. FogWindow is for anyone on North India's roads this winter: office commuters, school buses, families, bus operators and truckers. Next we want morning alerts for your daily commute and Hindi voice. Leave when the fog lifts on your route."

---

## Checklist before recording

- [ ] Live URL works: `/api/health` returns `{"ok":true,...}`
- [ ] Replay Delhi → Lucknow shows "Leave at 10:30 am instead of 5:00 am"
- [ ] Browser zoom at 100%, notifications off
- [ ] Under 3:00 total (trim the live section if needed)
