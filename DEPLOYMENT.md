# Deployment

| | |
|---|---|
| Live app | https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com |
| Health check | https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/api/health |
| Demo link (replay) | https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/?from=Delhi&to=Lucknow&day=tomorrow&leave=05:00&flex=6&mode=replay&replayDate=2025-12-29 |
| AWS region | ap-south-1 (Mumbai) |
| CloudFormation stack | `fogwindow` (deployed 20 Dec 2026, ~22:23 IST; updated ~22:26 IST) |
| Resources | Lambda function (Node.js 22, arm64), HTTP API (API Gateway, throttled 10 rps / burst 20), DynamoDB table (on-demand, TTL, encrypted), IAM role (GetItem/PutItem on that table only); private S3 artifact bucket |

Smoke test on 20 Dec 2026, ~22:25 IST: health 200; page 200; replay and live plans 200 in 0.4–3.3 s on a cold cache and 0.12–0.24 s on a warm DynamoDB cache.

## Deploy or update

```bash
aws login
bash scripts/deploy.sh
```

## Remove everything

```bash
aws cloudformation delete-stack --stack-name fogwindow --region ap-south-1
# then empty and delete the fogwindow-artifacts-<account>-ap-south-1 bucket
```
