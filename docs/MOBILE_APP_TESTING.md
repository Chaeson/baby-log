# BabyLog 모바일 앱 개인 기기 테스트

## 현재 구성

- `web/ios`와 `web/android`는 Capacitor 앱 프로젝트입니다. 웹 화면과 기록 기능은 기존 Next.js 앱을 재사용합니다.
- 앱 테스트용 웹 자산은 `web/out`에 생성하며, 앱 안에 포함합니다. 데이터와 로그인 API는 기존 HTTPS AWS 주소를 사용합니다.
- 로그인은 Cognito에서 `link.chaeson.babylog://auth/callback`으로 돌아옵니다. AWS Cognito 앱 클라이언트와 API 설정에도 이 callback 및 앱 WebView origin 허용 설정이 반영되어야 합니다.
- iPhone 6 홈캠 송출은 기존 구형 Safari 웹 화면으로 유지합니다. Capacitor 앱의 대상 기기에서는 제외합니다.
- 모바일 빌드는 기본 웹 배포물을 바꾸지 않도록 `trailingSlash` 정적 경로를 별도로 사용합니다.

## 1. 로컬 환경 준비

현재 개발 Mac에는 Xcode 본체, Java, Android SDK/ADB가 설치되어 있지 않습니다.

- iPhone/iPad 개인 기기 설치: Mac App Store에서 Xcode를 설치하고 처음 실행해 추가 구성 요소 설치를 완료합니다. Apple 계정으로 Xcode에 로그인하면 무료 개인 팀으로 본인 기기에 직접 설치할 수 있습니다. 무료 프로비저닝 앱은 7일마다 다시 서명하고 설치해야 합니다. 개인 팀은 원격 푸시 알림 entitlement를 지원하지 않으므로 현재 Debug 설치는 푸시 entitlement 없이 빌드합니다.
- Android 개인 기기 설치: Android Studio를 설치하고 Setup Wizard에서 Android SDK와 플랫폼 도구를 설치합니다. Android Studio에서 `web/android`를 열고 기기에서 USB 디버깅을 허용합니다.
- 앱스토어 정식 출시에는 별도 등록이 필요합니다. 개인 iPhone 기기 테스트는 유료 Apple Developer Program 없이 Xcode로 할 수 있습니다.

## 2. 모바일 빌드 설정

1. `web/.env.mobile.example`을 참고해 `web/.env.mobile.local`을 만들고 Cognito domain과 app client ID를 입력합니다. 이 파일은 Git에 올라가지 않습니다.
2. `NEXT_PUBLIC_API_BASE_URL`에는 `https://babylog.chaeson.link`처럼 `/api/v1`을 붙이지 않은 HTTPS 사이트 주소를 넣습니다.
3. AWS Cognito 앱 클라이언트의 callback/logout URL 목록에 `link.chaeson.babylog://auth/callback`을 추가해야 합니다. API 배포 설정에는 같은 callback 주소와 `capacitor://localhost`, `https://localhost` origin 허용이 필요합니다. 저장소의 `infra/aws/auth.yml`, `infra/aws/serverless.yml`, `serverless/src/handler.mjs`에 그 설정이 준비되어 있습니다.
4. 위 AWS 설정이 적용된 후 `web` 디렉터리에서 `npm run build:mobile`을 실행합니다. 정적 웹 자산을 만들고 iOS·Android 프로젝트에 복사합니다.

## 3. iPhone 개인 기기 설치

1. iPhone을 Mac에 연결하고 잠금을 해제한 뒤 이 컴퓨터를 신뢰합니다.
2. `npm run open:ios`로 Xcode 프로젝트를 엽니다.
3. Xcode에서 `App` target의 **Signing & Capabilities**에 개인 Apple 계정을 선택합니다. Bundle ID는 `link.chaeson.babylog`입니다.
4. 실행 대상에서 본인 iPhone을 고르고 Run을 누릅니다.
5. iPhone에서 마이크 권한, 카메라 권한, Cognito 로그인, 기록 저장을 확인합니다. 홈캠은 앱을 전면에 둔 상태에서 점검합니다.

## 4. Android 개인 기기 설치

1. Android에서 개발자 옵션과 USB 디버깅을 켜고 USB 연결을 허용합니다.
2. `npm run open:android`로 Android Studio 프로젝트를 엽니다.
3. 설치할 휴대폰을 선택해 Run을 누릅니다.
4. 마이크 권한, 카메라 권한, Cognito 로그인, 기록 저장을 확인합니다.

## 출시 전 남은 준비

- 실제 Xcode 기기 빌드 및 Android Studio 빌드는 각 개발 도구 설치 후 진행해야 합니다.
- AWS stack template의 Cognito callback과 API CORS 변경은 이 문서 작성 시 AWS에 배포하지 않았습니다. 실제 로그인 테스트 전에 이 설정을 적용해야 합니다.
- 앱 아이콘·시작 화면, 스토어 개인정보 공개 항목, 심사용 계정, 이용약관·개인정보 처리 안내를 최종 준비해야 합니다.
- Apple 심사는 단순 웹사이트 포장 앱을 허용하지 않을 수 있습니다. 앱 내부 권한 안내, 로그인 복귀, 공유·알림 등 앱다운 동작을 실제 기기에서 확인한 뒤 제출합니다.
