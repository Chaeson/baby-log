# 월 1만원 이하 AWS 서버리스 배포

TwinLog의 4인 가족 파일럿 운영 경로는 **CloudFront/S3 + API Gateway HTTP API + Lambda +
DynamoDB on-demand + Cognito**입니다. ECS, ECR, VPC, NAT Gateway, ALB, Aurora를 신규 생성하지
않아 24시간 접근 가능하면서 유휴 컴퓨팅 비용이 발생하지 않게 구성했습니다.

기존 `backend/`와 `infra/aws/stack.yml`은 PostgreSQL 회귀 검증 및 향후 데이터 export 원본으로
보존합니다. 신규 배포는 `infra/aws/serverless.yml`과 `scripts/aws/deploy-serverless.sh`만 사용합니다.

## 비용 경계

사용자 4명, 텍스트 육아 기록 중심의 사용량에서는 Lambda·API Gateway·DynamoDB·S3/CloudFront가
각 서비스의 소량 사용 구간에 머무를 것으로 예상합니다. 월 계획 범위는 **약 1천~6천 원**이며
환율, 세금, 로그, 데이터 전송량에 따라 달라집니다. OpenAI API와 별도 도메인은 포함하지 않습니다.

- DynamoDB: `PAY_PER_REQUEST`, 사전 용량 예약 없음
- Lambda: ARM64 512 MiB, 최대 동시 실행 4, provisioned concurrency 없음
- API Gateway: HTTP API 기본 도메인, 커스텀 API 도메인 없음
- S3/CloudFront: private 정적 Web, CloudFront 기본 인증서
- Cognito: 이메일 로그인
- CloudWatch Logs: 7일 보존
- AWS Budget: 기본 USD 7의 80%/100% 알림. 비용을 자동 차단하지 않음

## 데이터 안전과 한계

- DynamoDB 테이블은 stack 삭제와 분리해 `Retain`하고 PITR을 활성화합니다.
- AWS 소유 KMS 암호화를 사용하며 DB/VPC 비밀번호가 필요 없습니다.
- 초대와 멱등 요청 marker에는 TTL을 사용합니다.
- 가족이 하나의 bounded aggregate입니다. 한 가족의 조회 데이터가 DynamoDB Query 1MB를
  넘기기 전 월별 event partition으로 확장해야 합니다.
- Care batch는 DynamoDB transaction으로 기록과 request marker를 함께 저장합니다.
- `/api/v1/voice/transcriptions`는 최대 7 MiB 녹음을 OpenAI로 전달합니다. 정형 음성 문장 parse와
  확인 후 일괄 저장도 서버리스 API에 포함됩니다.

## 배포 전 준비

1. AWS root access key를 삭제하거나 사용 중지하고 IAM Identity Center 또는 배포 역할 프로필을 만든다.
2. `aws sts get-caller-identity --profile twinlog-deploy`가 `:root`가 아닌지 확인한다.
3. 예산 알림 이메일과 전역에서 고유한 Cognito domain prefix를 정한다.
4. Node.js 22 이상, AWS CLI v2, npm을 설치한다. Docker는 필요하지 않다.
5. 음성 인식을 사용하려면 다음처럼 API 키를 무료 표준 SSM SecureString으로 등록한다.

```bash
aws --profile twinlog-deploy --region ap-northeast-2 ssm put-parameter \
  --name /twinlog/openai-api-key --type SecureString --overwrite \
  --value 'REPLACE_OPENAI_API_KEY'
```

키를 셸 history에 남기고 싶지 않다면 AWS Console의 Systems Manager → Parameter Store에서
SecureString으로 입력한다. 파라미터가 없어도 나머지 기능은 동작하고 음성 transcription만 503을 반환한다.

로컬 검증:

```bash
cd serverless
npm ci
npm test
npm run check

cd ../web
npm test -- --run
npm run lint
npm run build -- --webpack
```

## 배포

### 기존 환경과 분리된 신규 환경

기존 `twinlog-*` 환경을 건드리지 않고 동일한 스펙의 독립 환경을 만들 때는
`scripts/aws/deploy-serverless-new.sh`를 사용합니다. 이 스크립트는 접두사가 붙은 새
CloudFront/S3, Cognito, Lambda/API Gateway, DynamoDB, artifact bucket을 만들고, 이미 같은
접두사의 스택이 있으면 중단합니다. 계정 단위 Budget은 중복 생성하지 않고 기존 알림을 공유합니다.

```bash
AWS_PROFILE=twinlog-deploy \
STACK_PREFIX=twinlog-new \
COGNITO_DOMAIN_PREFIX=twinlog-ACCOUNT-new-kr \
CONFIRM_NEW_DEPLOY=DEPLOY_NEW \
  ./scripts/aws/deploy-serverless-new.sh
```

`STACK_PREFIX`와 Cognito 도메인 prefix는 새 환경마다 고유하게 지정합니다. 이 배포는 기존
환경의 사용자·DynamoDB 데이터와 공유하지 않으므로 새 환경에서는 Cognito 가입과 가족 설정을
다시 해야 합니다.

다음 명령은 실제 AWS 리소스와 비용을 생성합니다. 스크립트는 root ARN이면 중단하고
`CONFIRM_DEPLOY=DEPLOY`가 없으면 아무것도 만들지 않습니다.

```bash
cd /path/to/TwinLog
AWS_PROFILE=twinlog-deploy \
ALERT_EMAIL=REPLACE_EMAIL \
COGNITO_DOMAIN_PREFIX=REPLACE_GLOBALLY_UNIQUE_PREFIX \
MONTHLY_BUDGET_USD=7 \
CONFIRM_DEPLOY=DEPLOY \
  ./scripts/aws/deploy-serverless.sh
```

배포 순서는 Budget → Web S3/CloudFront → Cognito → artifact S3 → Lambda/DynamoDB/API Gateway →
Web 정적 export입니다. Lambda package artifact는 별도 private S3 bucket에 저장하고 30일 뒤
자동 삭제합니다.

배포 후 다음을 확인합니다.

1. Budget 구독 확인 이메일 승인
2. Web URL에서 Cognito 가입·로그인
3. 가족과 첫째/둘째 생성
4. 분유·기저귀·수면 기록 후 Dashboard 즉시 갱신
5. 기록/인사이트 페이지 조회
6. 로그아웃 후 가족 API가 401/403을 반환하는지 확인

## 롤백과 삭제

Lambda 코드는 CloudFormation 배포 단위로 갱신합니다. 이전 packaged template과 S3 artifact가
남아 있는 30일 동안 이전 코드로 stack update할 수 있습니다. DynamoDB item 형식을 바꿀 때는
기존 reader와 호환되는 필드를 먼저 추가하고, backfill 후 구 필드를 제거합니다.

DynamoDB 테이블과 Web/artifact bucket은 `Retain`이라 stack 삭제 후에도 데이터와 소액의 저장
비용이 남을 수 있습니다. 삭제가 필요할 때는 백업/export 여부와 정확한 리소스 이름을 확인한 뒤
별도로 제거합니다.
