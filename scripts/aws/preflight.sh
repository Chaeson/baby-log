#!/usr/bin/env bash
set -euo pipefail

region="ap-northeast-2"
profile="${AWS_PROFILE:-twinlog-deploy}"

for command_name in aws git npm; do
  if ! command -v "${command_name}" >/dev/null 2>&1; then
    echo "필수 명령을 찾을 수 없습니다: ${command_name}" >&2
    exit 1
  fi
done

identity_arn="$(aws sts get-caller-identity --profile "${profile}" --region "${region}" --query Arn --output text)"
account_id="$(aws sts get-caller-identity --profile "${profile}" --region "${region}" --query Account --output text)"

if [[ "${identity_arn}" == *":root" ]]; then
  echo "중단: AWS root 자격 증명으로는 배포하지 않습니다. IAM Identity Center 프로필을 사용하세요." >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "중단: Docker CLI가 설치되어 있지 않습니다." >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "중단: Docker 엔진이 실행 중이 아닙니다." >&2
  exit 1
fi
if ! command -v docker-buildx >/dev/null 2>&1 && ! docker buildx version >/dev/null 2>&1; then
  echo "중단: Docker buildx를 찾을 수 없습니다." >&2
  exit 1
fi

echo "AWS account: ${account_id}"
echo "AWS identity: ${identity_arn}"
echo "AWS region: ${region}"
echo "Docker: ready"
