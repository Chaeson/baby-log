# ECS + Aurora 배포 준비 (레거시·신규 배포 금지)

> 월 1만원 이하의 신규 파일럿 배포는 이 문서가 아니라
> [AWS_SERVERLESS_DEPLOYMENT.md](AWS_SERVERLESS_DEPLOYMENT.md)를 사용한다. 이 템플릿은
> 기존 PostgreSQL 구현의 회귀 검증과 마이그레이션 참고를 위해서만 보존한다.

기존 Kotlin/Spring Boot API와 Flyway V1 스키마를 유지하고 V2로 인증 연결·초대·멱등 저장 테이블을 추가한다. 최신 변경과 인증/Web 배포 순서는 [MVP_HANDOFF.md](MVP_HANDOFF.md)를 함께 참고한다.
`infra/aws/stack.yml`은 **서울 리전의 인증된 저비용 파일럿 환경**이며 공개 서비스 출시 완료를 의미하지 않는다.
이 저장소 변경만으로 AWS 리소스가 생성되지는 않는다. 실제 계정 적용·과금은 별도 승인 후 진행한다.

## 기본 사양과 비용 경계

| 항목 | 기본값 | 의미 |
|---|---|---|
| ECS Fargate | ARM64, 0.25 vCPU, 1 GiB, On-Demand 태스크 1개 | 상시 실행, Spot/자동 중지 없음 |
| Aurora PostgreSQL | 16.3 이상, Serverless v2 writer 1개, 0~1 ACU | 15분 유휴 후 자동 정지, 읽기 복제본 없음 |
| 진입점 | API Gateway HTTP API + VPC Link + Cloud Map | 기본 HTTPS URL, ALB·ACM·API 도메인 없음 |
| 네트워크 | AZ 2개, public 앱 서브넷 + isolated DB 서브넷 | NAT Gateway·유료 VPC endpoint 없음 |
| JVM / DB pool | heap 최대 55%, Serial GC, 연결 1~4개 | 1 GiB 시작점; 부하 검증 전 용량 보장 아님 |
| 보존 | DB 백업 7일, 로그 7일, 삭제 방지·삭제 시 snapshot | 보존 데이터도 비용 발생 |

**ECS 태스크를 24시간 상시 실행하면 “AWS 전체 월 1만원대”를 보장할 수 없다.**
ALB·ACM·API 도메인을 제거하고 Aurora를 0 ACU까지 정지시켜 고정비를 줄였지만,
Fargate와 태스크 공인 IPv4는 실행 시간만큼 계속 과금된다. 1만원대가 엄격한 상한이면
확인할 때만 ECS desired count를 1로 올리고 평소에는 0으로 내리는 운영 방식이 필요하다.
0 ACU에서 깨어나는 첫 DB 요청은 보통 약 15초, 24시간 이상 유휴 시 30초 이상 걸릴 수 있다.
즉시 응답이 더 중요하면 `AuroraMinAcu=0.5`로 바꾸되 DB 비용이 계속 발생한다.
[Fargate 요금](https://aws.amazon.com/fargate/pricing/), [Aurora 요금](https://aws.amazon.com/rds/aurora/pricing/)을 기준으로
서울 리전에서 다음을 **모두 포함**한 견적을 만든 뒤 적용한다:

- 실제 실행 시간 기준 Fargate CPU/메모리, 태스크 공인 IPv4와 Aurora ACU 사용료
- API Gateway 요청·데이터 전송, Cloud Map namespace/discovery 사용료
- Aurora 저장 공간·I/O·초과 백업, CloudWatch 로그, Secrets Manager, ECR 이미지 저장
- DNS/도메인, 인터넷 전송료, 세금·환율, 별도 Web 호스팅과 OpenAI 사용료
- 배포 중 잠시 태스크 2개가 겹치는 비용

배포 전 AWS Budgets의 **계정 전체 월 비용** 알림을 설정한다. 알림은 지출을 차단하지 않는다.
엄격한 월 1만원대가 우선이면 ECS+Aurora 상시 가동 조건을 변경해야 한다.

외부 확인을 시작하거나 끝낼 때 다음 명령으로 Fargate 실행 시간을 줄인다. `off` 상태에서는 Web URL은
열리지만 API 저장/조회는 동작하지 않는다. 다시 `on`한 뒤 준비까지 수 분 걸릴 수 있다.

```bash
AWS_PROFILE=twinlog-deploy ./scripts/aws/pilot-power.sh on
AWS_PROFILE=twinlog-deploy ./scripts/aws/pilot-power.sh status
AWS_PROFILE=twinlog-deploy ./scripts/aws/pilot-power.sh off
```

## 파일과 나중에 입력할 값

- `infra/aws/ecr.yml`: 이미지 저장소를 먼저 생성. immutable release tag, push scan, tagged 이미지 보존.
- `infra/aws/budget.yml`: 계정 전체 월 비용의 80%/100%와 100% 예측 알림. 비용을 자동 차단하지는 않음.
- `infra/aws/stack.yml`: VPC, SG, Aurora, secret, ECS, Cloud Map, API Gateway/VPC Link.
- `infra/aws/parameters.example.yml`: `parameters.local.yml`로 복사 후 `REPLACE_*`를 채운다. 로컬 파일은 Git 제외.
- `backend/src/main/resources/application-prod.yml`: DB pool, HTTP thread 수 등 환경변수 기본값.
- `backend/certs/`: AWS 공식 서울 CA와 checksum. 이미지에 포함하며 JDBC `verify-full`로 호스트명까지 검증.
- `.github/workflows/backend-verify.yml`: PostgreSQL 테스트·CloudFormation lint·ARM64 빌드. AWS 배포는 하지 않음.

필수 입력은 ECR URI/ARN, 이미지 release tag, 자동 일시정지를 지원하는 Aurora 16 minor 버전,
Cognito issuer/client ID와 Web HTTPS origin이다. API는 API Gateway 기본 HTTPS URL을 사용하므로
API 도메인·ACM 인증서·Route 53 zone이 필요 없다. Web 호스팅은 `infra/aws/web.yml`로 별도 생성한다.

AWS CLI는 root access key를 사용하지 않는다. IAM Identity Center의 임시 자격 증명이나 최소 권한
배포 역할을 사용하고, `aws sts get-caller-identity` 결과가 `:root`이면 리소스를 만들기 전에 중단한다.

## 배포 전 로컬 검증

Java 21과 Docker가 필요하다. 테스트용 DB는 실데이터와 분리된 `twinlog_test`만 사용한다.

```bash
# 저장소 루트
docker compose -f compose.test.yml up -d --wait
cd backend
./gradlew test bootJar
PG_TEST_URL=jdbc:postgresql://127.0.0.1:15432/twinlog_test \
PG_TEST_USERNAME=twinlog_test PG_TEST_PASSWORD=local-test-only-password \
  ./gradlew postgresTest
```

같은 DB를 둔 채 `postgresTest`를 한 번 더 실행하면 새 애플리케이션 프로세스에서 Flyway 재실행과 API 동작을 확인한다.
테스트는 가족·아이·기록 저장, 날짜 조회, 동시 수면 시작, PostgreSQL 타입과 Hibernate validate를 포함한다.
설정이 없거나 원격 DB 주소이면 `postgresTest`는 실패하며 H2로 대체하지 않는다.
테스트 전용 compose에는 영구 volume이 없다. 정지하면 테스트 DB가 사라지므로 실제 기록을 넣지 않는다.

```bash
# 저장소 루트; Docker 실행 엔진이 있는 환경
docker compose config --quiet
uvx --from cfn-lint==1.46.0 cfn-lint --template infra/aws/ecr.yml infra/aws/stack.yml --regions ap-northeast-2
docker buildx build --platform linux/arm64 --load -t twinlog-backend:verify ./backend
```

실제 제품 흐름은 `docker compose up --build`로 지속형 로컬 PostgreSQL과 API를 함께 띄워 확인한다.
이 기본 compose는 **로컬 전용 비밀번호와 HTTP**를 사용하며 AWS 운영 배포용이 아니다.
Aurora 네트워크·TLS·권한과 0.25 vCPU 부하는 별도 파일럿 검증이 필요하다.

## AWS 적용 순서 (아직 실행하지 않음)

AWS CLI v2, Docker buildx, 적절한 IAM 배포 권한, 예산 승인과 위 필수값을 준비한다.
다음 명령은 실행하는 시점에 AWS 상태를 변경한다. 예시의 `REPLACE_*`를 그대로 실행하지 않는다.

가장 먼저 `budget.yml`을 배포하고 알림 이메일에서 구독을 승인한다. 금액은 USD 기준이며 환율·세금 때문에
원화 청구액과 정확히 일치하지 않는다.

```bash
aws cloudformation deploy --region ap-northeast-2 --stack-name twinlog-budget \
  --template-file infra/aws/budget.yml \
  --parameter-overrides AlertEmail=REPLACE_EMAIL MonthlyBudgetUsd=10
```

### 1. 엔진 버전 확인과 이미지 준비

minor 버전을 추측해 고정하지 않는다. 계정/리전에서 제공하는 16.3 이상 값 중 0 ACU를 지원하는 버전을
확인한 뒤 `AuroraEngineVersion`에 넣는다.

```bash
aws rds describe-orderable-db-instance-options --region ap-northeast-2 \
  --engine aurora-postgresql --db-instance-class db.serverless \
  --query 'OrderableDBInstanceOptions[].EngineVersion' --output text

aws cloudformation deploy --region ap-northeast-2 --stack-name twinlog-images \
  --template-file infra/aws/ecr.yml
aws cloudformation describe-stacks --region ap-northeast-2 --stack-name twinlog-images \
  --query 'Stacks[0].Outputs'
```

반환된 `RepositoryUri`와 `RepositoryArn`을 사용한다. 이미지는 **현재 테스트한 변경을 포함**해 빌드하고
동일 태그를 덮어쓰지 않는다. Git 커밋 SHA 등 고유 release ID를 쓴다.

```bash
aws ecr get-login-password --region ap-northeast-2 | docker login \
  --username AWS --password-stdin REPLACE_ACCOUNT.dkr.ecr.ap-northeast-2.amazonaws.com
docker buildx build --platform linux/arm64 --push \
  -t REPLACE_REPOSITORY_URI:REPLACE_RELEASE_ID ./backend
```

### 2. 변경 계획 검토 후 실행

`parameters.local.yml`의 필수 항목을 채우고 새 배포는 `CREATE`, 기존 stack 변경은 `UPDATE`로 둔다.
UPDATE도 모든 기존 parameter 값을 유지해 넣고 `ChangeSetName`만 새 release ID로 바꾼다.

```bash
aws cloudformation create-change-set --region ap-northeast-2 \
  --cli-input-yaml file://infra/aws/parameters.local.yml \
  --template-body file://infra/aws/stack.yml
aws cloudformation describe-change-set --region ap-northeast-2 \
  --stack-name twinlog-pilot --change-set-name REPLACE_RELEASE_ID
# 리소스·DB replacement 여부·월 비용을 확인한 뒤에만 실행
aws cloudformation execute-change-set --region ap-northeast-2 \
  --stack-name twinlog-pilot --change-set-name REPLACE_RELEASE_ID
```

stack output의 `ApiUrl`에서 `/actuator/health/liveness`가 `UP`인지 확인한다. 이 경로와
`/api/v1/session/config`만 API Gateway에서 익명 접근을 허용하며, 나머지는 Cognito JWT가 필요하다.
Web에는 `NEXT_PUBLIC_API_BASE_URL=<ApiUrl>`을 **빌드 시** 지정한다.
`WebAllowedOrigins`는 실제 Web origin과 일치해야 한다. CORS는 인증이나 접근 제어가 아니다.
API Gateway와 Backend가 같은 issuer/client ID를 검증하므로 브라우저의 access token만 통과한다.

## DB 초기화, 비밀값과 권한

빈 Aurora에서 앱이 시작하면 Flyway V1~V4가 스키마와 제한된 runtime role을 만들고 Hibernate는 `validate`만 실행한다.
`local` 프로필/Hibernate `create-drop`을 운영에 사용하지 않는다. 배포된 migration은 수정하지 않고 새 버전을 추가한다.
비밀번호는 Secrets Manager가 생성하고 CloudFormation은 dynamic reference만 사용한다.
앱에는 ECS execution role이 필요한 secret 값만 주입하고 task role에는 AWS API 권한을 주지 않는다.

CloudFormation은 관리자용 `DatabaseSecret`과 runtime용 `AppDatabaseSecret`을 따로 생성한다.
Flyway V4는 `twinlog_app` role을 생성하고 CONNECT, schema USAGE, 테이블 DML과 sequence 사용 권한만 부여한다.
서비스 DataSource는 runtime secret을 사용하고 Flyway만 관리자 secret을 사용한다. DB는 인터넷에서 직접 접근할 수 없다.

위 분리는 **DB 연결 권한 분리**다. 아직 같은 앱 프로세스에 Flyway 관리자 secret이 있으므로 완전한 권한 격리는 아니다.
공개 출시 전에는 migration을 전용 일회성 task로 옮기고 서비스에서 관리자 secret을 제거해야 한다.
현재 구현은 인증된 파일럿용이며 가족별 권한 검사·초대·요청 제한이 적용돼 있다.
공개 출시 전에는 감사 로그, 계정 복구와 운영자 지원 절차를 추가 검증한다.

`OpenAiSecretArn`은 JSON이 아닌 **API key 하나의 SecretString**을 가리킨다. 비어 있으면 기존 STT는 미설정 오류를 반환한다.
선택적 secret은 같은 계정·서울 리전과 AWS-managed Secrets Manager 암호화 키를 전제로 한다.
고객 관리 KMS 키를 쓰면 execution role의 scoped `kms:Decrypt`와 key policy를 별도로 추가해야 한다.

비밀번호 자동 회전은 아직 구성하지 않았다. 임의로 runtime secret 값만 바꾸면 DB role과 불일치한다.
회전은 새 forward migration 또는 승인된 관리 task로 role 암호를 먼저 맞춘 뒤 ECS task를 교체해야 한다.
[AWS secret 주입 문서](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html),
[CloudFormation secret 갱신 주의](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/dynamic-references-secretsmanager.html)를 참고한다.

## 운영 검증과 롤백

- ECS 컨테이너 liveness는 JVM만 확인한다. API Gateway는 Cloud Map으로 정상 ECS task를 발견한다.
- DB readiness 주기 확인과 Hikari 상시 idle 연결을 두지 않아야 Aurora가 0 ACU로 정지할 수 있다.
- 기존 정상 배포가 있으면 ECS circuit breaker가 실패한 rolling 배포를 되돌린다. 최초 배포에는 되돌릴 정상 버전이 없다.
- 릴리스 rollback은 이전 ECR 태그로 `ImageUri`를 변경한다. **DB migration은 자동 rollback되지 않는다.**
- family 등록 → 분유/기저귀/수면 저장 → timeline/insight 조회 → task 교체 후 동일 기록 조회를 점검한다.
- CloudWatch CPU/메모리, API Gateway 4xx/5xx/지연, Aurora 용량/연결 수를 보고 1 GiB와 1 ACU 상한이 충분한지 판단한다.
- 태스크 1개와 writer 1개이므로 장애/정비 시 공백이 있을 수 있다. “상시 실행”은 “무중단 보장”과 다르다.
- DB 삭제 방지가 켜져 있어 stack 삭제가 바로 완료되지 않는다. 승인된 정리 시에만 해제하고 snapshot을 확인한다.
- DB snapshot, secret, ECR 저장소와 로그는 삭제 후에도 보존될 수 있고 요금이 남는다. 수동 정리 대상과 복구 가능성을 확인한다.

## 현재 검증 범위

로컬 테스트와 운영 JAR 빌드는 배포 직전에 다시 실행한다. CloudFormation은 로컬 `cfn-lint`와
안전한 IAM 자격 증명의 `aws cloudformation validate-template`을 모두 통과시킨 후 change set을 만든다.
운영 JAR에서 PostgreSQL/Flyway 포함 및 H2 미포함 확인. 실DB 테스트 접속값 누락 시 안전하게 중단됨도 확인했다.
Docker/PostgreSQL 미설치 환경에서는 ARM64 이미지 빌드와 native PostgreSQL 테스트를 실행한 것으로 간주하지 않는다.
GitHub 검증 workflow는 준비만 했으며 실제 실행·AWS 계정 validation·ECS/Aurora 접속은 아직 하지 않았다.
