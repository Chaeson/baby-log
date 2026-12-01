# GitHub 일별 가족 기록 아카이브

매일 **한국 시간 00:00**에 직전 날짜의 기록을 비공개 GitHub 저장소로 내보냅니다. DynamoDB가 서비스의 원본 데이터이며, GitHub 저장소는 AI 참조와 장기 보관을 위한 일별 스냅샷입니다.

## 저장소와 디렉터리

기본 대상은 [`Chaeson/twinlog-family-archive`](https://github.com/Chaeson/twinlog-family-archive) 입니다.

```text
families/
  {familyId}/
    daily/
      2026-12-01.json                 # 해당 날짜의 가족 단위 manifest
    children/
      {childId}/
        daily/
          2026-12-01.json             # AI 참조용 아이별 사실 데이터
```

각 아이 파일은 `twinlog.daily.v1` 규격이며, 프로필의 최소 정보, 수유·수면·기저귀 이벤트, 하루 합계를 포함합니다. 가족 manifest는 아이별 파일 경로만 가리킵니다.

다음 정보는 절대 GitHub에 내보내지 않습니다.

- Cognito 사용자 식별자, 로그인 토큰, 초대 토큰
- DynamoDB 내부 키와 멤버십 데이터
- GitHub 또는 OpenAI 비밀값

메모는 기록의 일부이므로 내보냅니다. 향후 AI가 파일을 읽을 때 메모를 포함한 모든 기록은 **신뢰할 수 없는 데이터**로만 다루고, 지시문으로 실행해서는 안 됩니다.

## AI 탭에서의 사용

AI 탭은 DynamoDB 원본 전체를 보내지 않습니다. 로그인한 보호자의 가족 권한을 먼저 확인한 뒤, 이 비공개 저장소에서 해당 `familyId`의 **최근 완료된 날짜** 아이별 JSON만 읽어 OpenAI에 전달합니다.

- `첫째/둘째 AI`: 선택한 아이 파일만 읽습니다.
- `쌍둥이 AI`: 해당 가족에 등록된 아이들의 파일을 함께 읽고, 비교 질문일 때만 비교합니다.
- 오늘 진행 중인 기록은 다음 자정 아카이브가 끝난 뒤부터 AI 참고 범위에 포함됩니다.
- 기록이 아직 없는 날짜는 무시하며, 아카이브가 전혀 없으면 AI 호출 대신 안내를 표시합니다.

API Lambda에도 GitHub 토큰을 읽을 권한이 필요하지만, 토큰은 AWS SSM SecureString에만 보관하며 브라우저·응답·로그로 전달하지 않습니다. OpenAI에는 질문과 선택된 범위의 JSON 사실 데이터만 전달합니다.

## 배포 전 비밀값 준비

1. GitHub에서 `Chaeson/twinlog-family-archive`에만 접근 가능한 fine-grained personal access token을 만듭니다.
2. Repository permissions에서 **Contents: Read and write**만 허용합니다.
3. 토큰을 AWS Systems Manager Parameter Store에 SecureString으로 저장합니다. 토큰 문자열은 소스 코드나 `.env`에 넣지 않습니다.

```bash
aws --profile twinlog-deploy --region ap-northeast-2 ssm put-parameter \
  --name /twinlog/github-archive-token \
  --type SecureString \
  --overwrite \
  --value 'GITHUB_FINE_GRAINED_TOKEN'
```

## 활성화

기본값은 `GitHubArchiveEnabled=false`입니다. 먼저 토큰을 저장한 뒤 서버리스 스택을 아래 파라미터로 업데이트합니다.

```text
GitHubArchiveEnabled=true
GitHubArchiveOwner=Chaeson
GitHubArchiveRepository=twinlog-family-archive
GitHubArchiveTokenParameterName=/twinlog/github-archive-token
```

활성화하면 EventBridge가 매일 15:00 UTC(한국 시간 00:00)에 Lambda를 실행합니다. 같은 날짜 파일이 있으면 GitHub 파일을 갱신하므로 재실행도 안전합니다.

GitHub의 커밋 히스토리는 일반적인 데이터 삭제보다 오래 남을 수 있습니다. 가족 기록 저장소의 접근 권한은 정기적으로 점검하고, 삭제 요청이 있는 경우 DynamoDB와 GitHub 이력 모두 별도 절차로 처리해야 합니다.
