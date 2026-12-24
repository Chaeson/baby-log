#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
region="ap-northeast-2"
profile="${AWS_PROFILE:-twinlog-deploy}"
release_id="${RELEASE_ID:-$(git -C "${repo_root}" rev-parse --short=12 HEAD)}"
monthly_budget_usd="${MONTHLY_BUDGET_USD:-10}"
openai_secret_arn="${OPENAI_SECRET_ARN:-}"

: "${ALERT_EMAIL:?ALERT_EMAIL을 설정하세요.}"
: "${COGNITO_DOMAIN_PREFIX:?COGNITO_DOMAIN_PREFIX를 설정하세요.}"
: "${AURORA_ENGINE_VERSION:?AURORA_ENGINE_VERSION을 설정하세요. 예: 16.4}"

if [[ "${CONFIRM_DEPLOY:-}" != "DEPLOY" ]]; then
  echo "중단: 과금 리소스 생성을 확인하려면 CONFIRM_DEPLOY=DEPLOY를 설정하세요." >&2
  exit 1
fi
if [[ ! "${AURORA_ENGINE_VERSION}" =~ ^16\.[0-9]+$ ]] || (( ${AURORA_ENGINE_VERSION#16.} < 3 )); then
  echo "중단: 0 ACU 자동 일시정지를 지원하는 Aurora PostgreSQL 16.3 이상을 지정하세요." >&2
  exit 1
fi

AWS_PROFILE="${profile}" "${repo_root}/scripts/aws/preflight.sh"

aws_cmd=(aws --profile "${profile}" --region "${region}")

stack_output() {
  local stack_name="$1"
  local output_key="$2"
  "${aws_cmd[@]}" cloudformation describe-stacks \
    --stack-name "${stack_name}" \
    --query "Stacks[0].Outputs[?OutputKey=='${output_key}'].OutputValue | [0]" \
    --output text
}

available_versions="$("${aws_cmd[@]}" rds describe-orderable-db-instance-options \
  --engine aurora-postgresql \
  --db-instance-class db.serverless \
  --query "OrderableDBInstanceOptions[?EngineVersion=='${AURORA_ENGINE_VERSION}'].EngineVersion" \
  --output text)"
if [[ -z "${available_versions}" || "${available_versions}" == "None" ]]; then
  echo "중단: 서울 리전에서 db.serverless로 제공되는 엔진 버전이 아닙니다: ${AURORA_ENGINE_VERSION}" >&2
  exit 1
fi

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-budget \
  --template-file "${repo_root}/infra/aws/budget.yml" \
  --parameter-overrides AlertEmail="${ALERT_EMAIL}" MonthlyBudgetUsd="${monthly_budget_usd}" \
  --no-fail-on-empty-changeset

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-web \
  --template-file "${repo_root}/infra/aws/web.yml" \
  --no-fail-on-empty-changeset
web_origin="$(stack_output twinlog-web WebOrigin)"
web_bucket="$(stack_output twinlog-web BucketName)"
distribution_id="$(stack_output twinlog-web DistributionId)"

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-auth \
  --template-file "${repo_root}/infra/aws/auth.yml" \
  --parameter-overrides WebCallbackUrl="${web_origin}/dashboard" DomainPrefix="${COGNITO_DOMAIN_PREFIX}" \
  --no-fail-on-empty-changeset
auth_issuer="$(stack_output twinlog-auth AuthIssuer)"
auth_client_id="$(stack_output twinlog-auth AuthClientId)"
auth_domain="$(stack_output twinlog-auth AuthDomain)"

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-images \
  --template-file "${repo_root}/infra/aws/ecr.yml" \
  --no-fail-on-empty-changeset
repository_uri="$(stack_output twinlog-images RepositoryUri)"
repository_arn="$(stack_output twinlog-images RepositoryArn)"
image_uri="${repository_uri}:${release_id}"

"${aws_cmd[@]}" ecr get-login-password | docker login \
  --username AWS \
  --password-stdin "${repository_uri%%/*}"
if command -v docker-buildx >/dev/null 2>&1; then
  buildx=(docker-buildx)
else
  buildx=(docker buildx)
fi
"${buildx[@]}" build --platform linux/arm64 --push --tag "${image_uri}" "${repo_root}/backend"

app_parameters=(
  AuthIssuer="${auth_issuer}"
  AuthClientId="${auth_client_id}"
  ImageUri="${image_uri}"
  RepositoryArn="${repository_arn}"
  AuroraEngineVersion="${AURORA_ENGINE_VERSION}"
  WebAllowedOrigins="${web_origin}"
  TaskMemory=1024
  AuroraMinAcu=0
  AuroraMaxAcu=1
  AuroraAutoPauseSeconds=900
  LogRetentionDays=7
)
if [[ -n "${openai_secret_arn}" ]]; then
  app_parameters+=(OpenAiSecretArn="${openai_secret_arn}")
fi

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name twinlog-pilot \
  --template-file "${repo_root}/infra/aws/stack.yml" \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides "${app_parameters[@]}" \
  --no-fail-on-empty-changeset
api_url="$(stack_output twinlog-pilot ApiUrl)"

(
  cd "${repo_root}/web"
  STATIC_EXPORT=1 \
  NEXT_PUBLIC_API_BASE_URL="${api_url}" \
  NEXT_PUBLIC_AUTH_DOMAIN="${auth_domain}" \
  NEXT_PUBLIC_AUTH_CLIENT_ID="${auth_client_id}" \
  NEXT_PUBLIC_AUTH_REDIRECT_URI="${web_origin}/dashboard" \
    npm run build -- --webpack
)
"${aws_cmd[@]}" s3 sync "${repo_root}/web/out" "s3://${web_bucket}" --delete
"${aws_cmd[@]}" cloudfront create-invalidation --distribution-id "${distribution_id}" --paths '/*' >/dev/null

echo "배포 요청 완료"
echo "Web: ${web_origin}/dashboard"
echo "API: ${api_url}"
echo "Cognito: ${auth_domain}"
echo "Budget 알림 이메일의 구독 확인도 완료하세요: ${ALERT_EMAIL}"
