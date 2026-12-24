#!/usr/bin/env bash
set -euo pipefail

region="ap-northeast-2"
profile="${AWS_PROFILE:-twinlog-deploy}"

for command_name in aws git npm node; do
  if ! command -v "${command_name}" >/dev/null 2>&1; then
    echo "필수 명령을 찾을 수 없습니다: ${command_name}" >&2
    exit 1
  fi
done

identity_arn="$(aws sts get-caller-identity --profile "${profile}" --region "${region}" --query Arn --output text)"
account_id="$(aws sts get-caller-identity --profile "${profile}" --region "${region}" --query Account --output text)"

if [[ "${identity_arn}" == *":root" ]]; then
  echo "중단: AWS root 자격 증명으로는 배포하지 않습니다. IAM Identity Center 또는 배포 역할을 사용하세요." >&2
  exit 1
fi

node_major="$(node -p 'process.versions.node.split(".")[0]')"
if (( node_major < 22 )); then
  echo "중단: Lambda와 동일한 Node.js 22 이상이 필요합니다. 현재: $(node --version)" >&2
  exit 1
fi

echo "AWS account: ${account_id}"
echo "AWS identity: ${identity_arn}"
echo "AWS region: ${region}"
echo "Node: $(node --version)"
