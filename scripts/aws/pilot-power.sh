#!/usr/bin/env bash
set -euo pipefail

action="${1:-status}"
region="ap-northeast-2"
profile="${AWS_PROFILE:-twinlog-deploy}"
stack_name="${TWINLOG_STACK_NAME:-twinlog-pilot}"

if [[ ! "${action}" =~ ^(on|off|status)$ ]]; then
  echo "사용법: $0 on|off|status" >&2
  exit 1
fi

identity_arn="$(aws sts get-caller-identity --profile "${profile}" --region "${region}" --query Arn --output text)"
if [[ "${identity_arn}" == *":root" ]]; then
  echo "중단: AWS root 자격 증명으로는 운영하지 않습니다." >&2
  exit 1
fi

cluster="$(aws cloudformation describe-stacks --profile "${profile}" --region "${region}" \
  --stack-name "${stack_name}" --query "Stacks[0].Outputs[?OutputKey=='EcsCluster'].OutputValue | [0]" --output text)"
service="$(aws cloudformation describe-stacks --profile "${profile}" --region "${region}" \
  --stack-name "${stack_name}" --query "Stacks[0].Outputs[?OutputKey=='EcsService'].OutputValue | [0]" --output text)"

if [[ "${action}" == "on" ]]; then
  aws ecs update-service --profile "${profile}" --region "${region}" --cluster "${cluster}" --service "${service}" --desired-count 1 >/dev/null
  echo "TwinLog ECS를 시작했습니다. 준비까지 수 분 걸릴 수 있습니다."
elif [[ "${action}" == "off" ]]; then
  aws ecs update-service --profile "${profile}" --region "${region}" --cluster "${cluster}" --service "${service}" --desired-count 0 >/dev/null
  echo "TwinLog ECS를 중지했습니다. Aurora는 유휴 연결이 닫힌 뒤 자동 일시정지됩니다."
else
  aws ecs describe-services --profile "${profile}" --region "${region}" --cluster "${cluster}" --services "${service}" \
    --query 'services[0].{desired:desiredCount,running:runningCount,pending:pendingCount,status:status}' --output table
fi
