import type { Metadata, Viewport } from "next";
import "./globals.css";
import { WorkspaceProvider } from "@/components/workspace";
import { Navigation } from "@/components/navigation";
import { AuthGate } from "@/components/auth-gate";

const isToyGame = process.env.NEXT_PUBLIC_PRODUCT === "toygame";

const title = "BabyLog — 오늘의 육아 기록";
const description = "분유, 수면, 기저귀를 말로 기록하고 가족과 함께 확인하세요. 쌍둥이도 아이별로 한눈에 비교하고, 최근 육아 기록을 바탕으로 AI에게 질문할 수 있어요.";

export const metadata: Metadata = isToyGame
  ? { title: "TOYGAME — 짧은 게임 한 판", description: "대중교통 이동 중 짧게 즐기는 미니게임" }
  : {
      title, description, applicationName: "BabyLog",
      openGraph: { title, description, siteName: "BabyLog", locale: "ko_KR", type: "website" },
      twitter: { card: "summary", title, description },
    };

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f1e8" },
    { media: "(prefers-color-scheme: dark)", color: "#161a18" },
  ],
};

import { Support } from "@/components/support";

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko">
      <body><AuthGate>{isToyGame ? children : <><WorkspaceProvider>{children}</WorkspaceProvider><Navigation /><Support /></>}</AuthGate></body>
    </html>
  );
}
