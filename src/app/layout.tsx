import type { ReactNode } from "react";
import "./globals.css";

export const metadata = { title: "看山坏结局馆 · 决定可以提前彩排", description: "由知乎公开经历提供参考的三幕决策预演。试一条路，再读档看看另一种走法，带走属于你的现实行动预案。", icons: { icon: "/icon.svg" } };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
