#!/usr/bin/env bash
# Deploy FogWindow to the AWS account in your current AWS CLI session.
# Needs: AWS CLI v2 (no SAM CLI required). Creates: a private artifact bucket,
# one CloudFormation stack (Lambda + HTTP API + DynamoDB).
set -euo pipefail
cd "$(dirname "$0")/.."

REGION="${AWS_REGION:-$(aws configure get region || true)}"
REGION="${REGION:-ap-south-1}"
STACK="${STACK_NAME:-fogwindow}"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
BUCKET="${ARTIFACT_BUCKET:-fogwindow-artifacts-${ACCOUNT}-${REGION}}"

echo "Account ${ACCOUNT}, region ${REGION}, stack ${STACK}"

if ! aws s3api head-bucket --bucket "$BUCKET" --region "$REGION" >/dev/null 2>&1; then
  echo "Creating private artifact bucket ${BUCKET}"
  if [ "$REGION" = "us-east-1" ]; then
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" >/dev/null
  else
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" \
      --create-bucket-configuration LocationConstraint="$REGION" >/dev/null
  fi
  aws s3api put-public-access-block --bucket "$BUCKET" --region "$REGION" \
    --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
fi

# The Lambda serves the web app too, so bundle the static files with it.
# Check first, so a broken web/ folder never leaves an empty bundle behind.
if [ ! -f web/index.html ]; then
  echo "web/index.html is missing; nothing to deploy." >&2
  exit 1
fi
rm -rf backend/public
mkdir -p backend/public .aws-build
cp web/*.html web/*.css web/*.js backend/public/

aws cloudformation package --region "$REGION" \
  --template-file template.yaml \
  --s3-bucket "$BUCKET" \
  --output-template-file .aws-build/packaged.yaml >/dev/null

aws cloudformation deploy --region "$REGION" \
  --template-file .aws-build/packaged.yaml \
  --stack-name "$STACK" \
  --capabilities CAPABILITY_IAM CAPABILITY_AUTO_EXPAND \
  --no-fail-on-empty-changeset

APP_URL="$(aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='AppUrl'].OutputValue" --output text)"
echo "FogWindow is live: ${APP_URL}"
