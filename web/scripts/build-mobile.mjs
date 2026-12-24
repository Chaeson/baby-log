import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import nextEnv from "@next/env";

const { loadEnvConfig } = nextEnv;

const root = process.cwd();
const mobileEnv = resolve(root, ".env.mobile.local");

if (existsSync(mobileEnv)) {
  for (const line of readFileSync(mobileEnv, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    const value = match[2].trim().replace(/^(['"])(.*)\1$/, "$2");
    process.env[match[1]] = value;
  }
}

loadEnvConfig(root, false);

for (const name of ["NEXT_PUBLIC_API_BASE_URL", "NEXT_PUBLIC_AUTH_DOMAIN", "NEXT_PUBLIC_AUTH_CLIENT_ID"]) {
  if (!process.env[name] || process.env[name].includes("REPLACE_")) {
    console.error(`앱 빌드 설정을 확인하세요: ${name} 값이 없습니다.`);
    process.exit(1);
  }
}

try {
  const apiBase = new URL(process.env.NEXT_PUBLIC_API_BASE_URL);
  const authDomain = new URL(process.env.NEXT_PUBLIC_AUTH_DOMAIN);
  if (apiBase.protocol !== "https:" || authDomain.protocol !== "https:") throw new Error("HTTPS 주소만 사용할 수 있습니다.");
  if (apiBase.pathname !== "/" || apiBase.search || apiBase.hash) throw new Error("API 주소에는 도메인만 입력하세요. /api/v1 경로는 붙이지 않습니다.");
} catch (error) {
  console.error(`모바일 앱의 API 또는 Cognito 주소가 올바르지 않습니다: ${error.message}`);
  process.exit(1);
}

process.env.STATIC_EXPORT = "1";
process.env.MOBILE_EXPORT = "1";
process.env.NEXT_PUBLIC_NATIVE_AUTH_REDIRECT_URI = "link.chaeson.babylog://auth/callback";
process.env.CAP_TELEMETRY_DISABLED = "1";

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, env: process.env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run("npm", ["run", "build", "--", "--webpack"]);
run("npx", ["cap", "sync"]);

console.log("BabyLog iOS·Android 테스트 빌드 파일이 준비됐습니다.");
