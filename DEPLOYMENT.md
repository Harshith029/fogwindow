# Deployment

| | |
|---|---|
| Live app | https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com |
| Health check | https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/api/health |
| Demo link (replay) | https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/?from=Delhi&to=Lucknow&day=tomorrow&leave=05:00&flex=6&mode=replay&replayDate=2025-12-29 |
| AWS region | ap-south-1 (Mumbai) |
| CloudFormation stack | `fogwindow` (first deployed 20 Dec 2026, ~22:23 IST; last updated 21 Dec 2026, 08:12 IST) |
| Resources | Lambda function (Node.js 22, arm64), HTTP API (API Gateway, throttled 10 rps / burst 20), DynamoDB table (on-demand, TTL, encrypted), IAM role (GetItem/PutItem on that table only); private S3 artifact bucket |

Smoke test on 20 Dec 2026, ~22:25 IST: health 200; page 200; replay and live plans 200 in 0.4–3.3 s on a cold cache and 0.12–0.24 s on a warm DynamoDB cache.

## Deploy or update

```bash
aws login
bash scripts/deploy.sh
```

## Check a release

```bash
curl -s https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/api/health
# Every page file served live must equal the one in web/ (prints nothing when they match)
for f in web/*.html web/*.css web/*.js; do
  curl -s "https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com/$(basename "$f")" | cmp - "$f" || echo "differs: $f"
done
node scripts/browser-check.cjs https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com
```

## Roll back

Commit `21a71b9` serves the release before the two-start verdict (live 08:12–09:14 IST on 21 Dec, assets `?v=9`, the same page and API files as `070d677`). Commit `f8689de` is the last release before the 21 Dec upgrade. Going back is the same deploy command, run from a checkout of the chosen commit; this undoes only the two-start verdict:

```bash
git worktree add ../fogwindow-rollback 21a71b9
bash ../fogwindow-rollback/scripts/deploy.sh
git worktree remove --force ../fogwindow-rollback
```

Old and new pages work with either API version, so a browser that still holds the previous page keeps working during a release or a rollback.

## Remove everything

```bash
aws cloudformation delete-stack --stack-name fogwindow --region ap-south-1
# then empty and delete the fogwindow-artifacts-<account>-ap-south-1 bucket
```
