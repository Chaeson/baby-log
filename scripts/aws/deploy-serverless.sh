#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
region="ap-northeast-2"
profile="${AWS_PROFILE:-twinlog-deploy}"
monthly_budget_usd="${MONTHLY_BUDGET_USD:-7}"

: "${ALERT_EMAIL:?ALERT_EMAIL을 설정하세요.}"
: "${COGNITO_DOMAIN_PREFIX:?COGNITO_DOMAIN_PREFIX를 설정하세요.}"

if [[ "${CONFIRM_DEPLOY:-}" != "DEPLOY" ]]; then
  echo "중단: 과금 리소스 생성을 확인하려면 CONFIRM_DEPLOY=DEPLOY를 설정하세요." >&2
  exit 1
fi

AWS_PROFILE="${profile}" "${repo_root}/scripts/aws/preflight-serverless.sh"
aws_cmd=(aws --profile "${profile}" --region "${region}")

stack_output() {
  local stack_name="$1"
  local output_key="$2"
  "${aws_cmd[@]}" cloudformation describe-stacks \
    --stack-name "${stack_name}" \
    --query "Stacks[0].Outputs[?OutputKey=='${output_key}'].OutputValue | [0]" \
    --output text
}

bootstrap_api_domain="example.invalid"
if "${aws_cmd[@]}" cloudformation describe-stacks --stack-name twinlog-serverless >/dev/null 2>&1; then
  existing_api_url="$(stack_output twinlog-serverless ApiUrl)"
  bootstrap_api_domain="${existing_api_url#https://}"
fi

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-budget \
  --template-file "${repo_root}/infra/aws/budget.yml" \
  --parameter-overrides AlertEmail="${ALERT_EMAIL}" MonthlyBudgetUsd="${monthly_budget_usd}" \
  --no-fail-on-empty-changeset

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-web \
  --template-file "${repo_root}/infra/aws/web.yml" \
  --parameter-overrides ApiDomain="${bootstrap_api_domain}" \
  --no-fail-on-empty-changeset
web_origin="$(stack_output twinlog-web WebOrigin)"
web_bucket="$(stack_output twinlog-web BucketName)"
distribution_id="$(stack_output twinlog-web DistributionId)"

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-auth \
  --template-file "${repo_root}/infra/aws/auth.yml" \
  --parameter-overrides WebCallbackUrl="${web_origin}/dashboard" LegacyCameraCallbackUrl="${web_origin}/legacy-camera.html" NativeCallbackUrl="link.chaeson.babylog://auth/callback" DomainPrefix="${COGNITO_DOMAIN_PREFIX}" \
  --no-fail-on-empty-changeset
auth_issuer="$(stack_output twinlog-auth AuthIssuer)"
auth_client_id="$(stack_output twinlog-auth AuthClientId)"
auth_domain="$(stack_output twinlog-auth AuthDomain)"

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-artifacts \
  --template-file "${repo_root}/infra/aws/artifacts.yml" \
  --no-fail-on-empty-changeset
artifact_bucket="$(stack_output twinlog-artifacts BucketName)"

(
  cd "${repo_root}/serverless"
  npm ci
  npm test
  npm run check
)

packaged_template="$(mktemp -t twinlog-serverless-packaged.XXXXXX.yml)"
trap 'rm -f "${packaged_template}"' EXIT
"${aws_cmd[@]}" cloudformation package \
  --template-file "${repo_root}/infra/aws/serverless.yml" \
  --s3-bucket "${artifact_bucket}" \
  --s3-prefix lambda \
  --output-template-file "${packaged_template}"
serverless_parameters=(
  AuthIssuer="${auth_issuer}" AuthClientId="${auth_client_id}"
  AuthTokenUrl="${auth_domain}/oauth2/token" AuthRedirectUri="${web_origin}/dashboard"
  LegacyAuthRedirectUri="${web_origin}/legacy-camera.html"
  NativeAuthRedirectUri="link.chaeson.babylog://auth/callback"
  WebAllowedOrigin="${web_origin}" LogRetentionDays=7
)
if [[ -n "${PUSH_PLATFORM_APPLICATION_ARN:-}" ]]; then
  serverless_parameters+=("PushPlatformApplicationArn=${PUSH_PLATFORM_APPLICATION_ARN}")
fi
"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-serverless \
  --template-file "${packaged_template}" \
  --capabilities CAPABILITY_IAM CAPABILITY_AUTO_EXPAND \
  --parameter-overrides "${serverless_parameters[@]}" \
  --no-fail-on-empty-changeset
api_url="$(stack_output twinlog-serverless ApiUrl)"
api_domain="${api_url#https://}"

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-web \
  --template-file "${repo_root}/infra/aws/web.yml" \
  --parameter-overrides ApiDomain="${api_domain}" \
  --no-fail-on-empty-changeset

(
  cd "${repo_root}/web"
  STATIC_EXPORT=1 \
  NEXT_PUBLIC_API_BASE_URL="${web_origin}" \
  NEXT_PUBLIC_AUTH_DOMAIN="${auth_domain}" \
  NEXT_PUBLIC_AUTH_CLIENT_ID="${auth_client_id}" \
  NEXT_PUBLIC_AUTH_REDIRECT_URI="${web_origin}/dashboard" \
  NEXT_PUBLIC_NATIVE_AUTH_REDIRECT_URI="link.chaeson.babylog://auth/callback" \
    npm run build -- --webpack
)
"${aws_cmd[@]}" s3 sync "${repo_root}/web/out" "s3://${web_bucket}" --delete
"${aws_cmd[@]}" cloudfront create-invalidation --distribution-id "${distribution_id}" --paths '/*' >/dev/null

echo "서버리스 배포 요청 완료"
echo "Web: ${web_origin}/dashboard"
echo "API: ${api_url}"
echo "Cognito: ${auth_domain}"
echo "Budget: USD ${monthly_budget_usd} (알림이며 지출 차단은 아님)"
