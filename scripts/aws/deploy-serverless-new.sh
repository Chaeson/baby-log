#!/usr/bin/env bash
set -euo pipefail

# Create a completely independent low-cost TwinLog environment.
# The account-wide budget is intentionally reused.
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
region="${AWS_REGION:-ap-northeast-2}"
profile="${AWS_PROFILE:-twinlog-deploy}"
stack_prefix="${STACK_PREFIX:-twinlog-new}"
domain_prefix="${COGNITO_DOMAIN_PREFIX:?COGNITO_DOMAIN_PREFIX를 설정하세요.}"

if [[ "${CONFIRM_NEW_DEPLOY:-}" != "DEPLOY_NEW" ]]; then
  echo "중단: 신규 AWS 리소스 생성을 확인하려면 CONFIRM_NEW_DEPLOY=DEPLOY_NEW를 설정하세요." >&2
  exit 1
fi
if [[ ! "${stack_prefix}" =~ ^[a-z][a-z0-9-]{2,30}$ ]]; then
  echo "STACK_PREFIX는 소문자, 숫자, 하이픈으로 3~31자여야 합니다." >&2
  exit 1
fi
if [[ ! "${domain_prefix}" =~ ^[a-z0-9-]{3,63}$ ]]; then
  echo "COGNITO_DOMAIN_PREFIX는 소문자, 숫자, 하이픈으로 3~63자여야 합니다." >&2
  exit 1
fi

for command_name in aws git npm node; do
  command -v "${command_name}" >/dev/null || { echo "필수 명령을 찾을 수 없습니다: ${command_name}" >&2; exit 1; }
done

aws_cmd=(aws --profile "${profile}" --region "${region}")
identity_arn="$("${aws_cmd[@]}" sts get-caller-identity --query Arn --output text)"
if [[ "${identity_arn}" == *":root" ]]; then
  echo "중단: AWS root 자격 증명으로 배포하지 않습니다." >&2
  exit 1
fi

stack_output() {
  local stack_name="$1" output_key="$2"
  "${aws_cmd[@]}" cloudformation describe-stacks --stack-name "${stack_name}" \
    --query "Stacks[0].Outputs[?OutputKey=='${output_key}'].OutputValue | [0]" --output text
}

stacks=("${stack_prefix}-web" "${stack_prefix}-auth" "${stack_prefix}-artifacts" "${stack_prefix}-serverless")
for stack_name in "${stacks[@]}"; do
  if "${aws_cmd[@]}" cloudformation describe-stacks --stack-name "${stack_name}" >/dev/null 2>&1; then
    echo "중단: 신규 배포 대상 스택이 이미 존재합니다: ${stack_name}" >&2
    exit 1
  fi
done

echo "AWS account: $("${aws_cmd[@]}" sts get-caller-identity --query Account --output text)"
echo "AWS region: ${region}"
echo "New stack prefix: ${stack_prefix}"

# Bootstrap the web distribution with a temporary API origin.
"${aws_cmd[@]}" cloudformation deploy \
  --stack-name "${stack_prefix}-web" --template-file "${repo_root}/infra/aws/web.yml" \
  --parameter-overrides ApiDomain=example.invalid --no-fail-on-empty-changeset
web_origin="$(stack_output "${stack_prefix}-web" WebOrigin)"
web_bucket="$(stack_output "${stack_prefix}-web" BucketName)"
distribution_id="$(stack_output "${stack_prefix}-web" DistributionId)"

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name "${stack_prefix}-auth" --template-file "${repo_root}/infra/aws/auth.yml" \
  --parameter-overrides WebCallbackUrl="${web_origin}/dashboard" LegacyCameraCallbackUrl="${web_origin}/legacy-camera.html" DomainPrefix="${domain_prefix}" \
  --no-fail-on-empty-changeset
auth_issuer="$(stack_output "${stack_prefix}-auth" AuthIssuer)"
auth_client_id="$(stack_output "${stack_prefix}-auth" AuthClientId)"
auth_domain="$(stack_output "${stack_prefix}-auth" AuthDomain)"

"${aws_cmd[@]}" cloudformation deploy \
  --stack-name "${stack_prefix}-artifacts" --template-file "${repo_root}/infra/aws/artifacts.yml" \
  --no-fail-on-empty-changeset
artifact_bucket="$(stack_output "${stack_prefix}-artifacts" BucketName)"

(
  cd "${repo_root}/serverless"
  npm ci
  npm test
  npm run check
)

packaged_template="$(mktemp -t twinlog-new-packaged.XXXXXX.yml)"
trap 'rm -f "${packaged_template}"' EXIT
"${aws_cmd[@]}" cloudformation package \
  --template-file "${repo_root}/infra/aws/serverless.yml" --s3-bucket "${artifact_bucket}" \
  --s3-prefix lambda --output-template-file "${packaged_template}"
"${aws_cmd[@]}" cloudformation deploy \
  --stack-name "${stack_prefix}-serverless" --template-file "${packaged_template}" \
  --capabilities CAPABILITY_IAM CAPABILITY_AUTO_EXPAND \
  --parameter-overrides AuthIssuer="${auth_issuer}" AuthClientId="${auth_client_id}" \
    AuthTokenUrl="${auth_domain}/oauth2/token" AuthRedirectUri="${web_origin}/dashboard" LegacyAuthRedirectUri="${web_origin}/legacy-camera.html" \
    WebAllowedOrigin="${web_origin}" LogRetentionDays=7 PushPlatformApplicationArn="${PUSH_PLATFORM_APPLICATION_ARN:-}" \
  --no-fail-on-empty-changeset
api_url="$(stack_output "${stack_prefix}-serverless" ApiUrl)"
api_domain="${api_url#https://}"

# Point the independent CloudFront distribution at its independent API.
"${aws_cmd[@]}" cloudformation deploy \
  --stack-name "${stack_prefix}-web" --template-file "${repo_root}/infra/aws/web.yml" \
  --parameter-overrides ApiDomain="${api_domain}" --no-fail-on-empty-changeset

(
  cd "${repo_root}/web"
  STATIC_EXPORT=1 \
  NEXT_PUBLIC_API_BASE_URL="${web_origin}" \
  NEXT_PUBLIC_AUTH_DOMAIN="${auth_domain}" \
  NEXT_PUBLIC_AUTH_CLIENT_ID="${auth_client_id}" \
  NEXT_PUBLIC_AUTH_REDIRECT_URI="${web_origin}/dashboard" \
  NEXT_PUBLIC_PRODUCT="${stack_prefix}" \
    npm run build -- --webpack
)
"${aws_cmd[@]}" s3 sync "${repo_root}/web/out" "s3://${web_bucket}" --delete
"${aws_cmd[@]}" cloudfront create-invalidation --distribution-id "${distribution_id}" --paths '/*' >/dev/null

echo "신규 독립 서버 배포 완료"
echo "Web: ${web_origin}/dashboard"
echo "API: ${api_url}"
echo "Cognito: ${auth_domain}"
echo "기존 twinlog-* 스택과 별도 DynamoDB/Cognito/API/Web 환경입니다."
echo "계정 예산 알림은 기존 twinlog-budget(USD 7)를 공유합니다."
