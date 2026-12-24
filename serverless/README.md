# TwinLog Serverless API

월 1만원 이하의 4인 가족 파일럿을 위한 AWS Lambda + DynamoDB 구현입니다. 기존 Web의
`/api/v1` 계약을 유지하며 기존 `backend/` Spring/PostgreSQL 구현은 로컬 회귀 검증과
데이터 이전 원본으로 보존합니다.

## 데이터 모델

단일 DynamoDB 테이블의 파티션 키는 가족·사용자·아이 lookup을 분리합니다.

- `FAMILY#{familyId}`: 가족, 아이 목록, 이벤트, 분유 재고, 건강·성장 기록, 멱등 요청
- `USER#{cognitoSub}`: 사용자와 가족 membership
- `CHILD#{childId}`: 이벤트 기록용 아이 lookup과 열린 수면 marker
- `SLEEP#{sleepId}`: 수면 종료용 event lookup
- `INVITE#{sha256(token)}`: TTL이 적용된 일회용 초대

육아 이벤트 sort key는 `EVENT#{ISO-8601}#{UUID}`이므로 가족 단위 날짜 순 조회가 가능합니다.
이 설계는 가족 1개·사용자 약 4명의 파일럿을 위한 bounded aggregate입니다. 공개 서비스에서
한 가족의 이벤트가 DynamoDB Query 1MB를 넘기기 전에 월별 버킷 파티션을 추가해야 합니다.

## 로컬 검증

```bash
cd serverless
npm install
npm test
npm run check
```

실제 AWS 배포는 저장소 루트의 `scripts/aws/deploy-serverless.sh`를 사용합니다. 이 스크립트는
AWS root 자격 증명을 거부하며 `CONFIRM_DEPLOY=DEPLOY`가 없으면 리소스를 만들지 않습니다.

## 현재 경계

- Dashboard, Timeline, Insight, 가족/아이, 빠른 기록, 수면, 분유 재고, 건강/성장,
  보호자 초대, 정형 음성 명령 확인 API가 포함됩니다.
- 브라우저 녹음 파일은 `/voice/transcriptions`에서 OpenAI로 전달합니다. 키는 Lambda 환경변수가
  아니라 `/twinlog/openai-api-key` SSM SecureString에서 읽으며, 7 MiB를 초과하는 파일은 거절합니다.
- 기존 PostgreSQL 데이터를 DynamoDB로 옮기는 일회성 export/import는 실제 운영 데이터가
  생기기 전에 작성·검증합니다. 현재 AWS에는 이전할 운영 데이터가 없습니다.
