import type { ReactNode } from "react";
import type { Metadata } from "next";
import { publicSiteUrl } from "@/lib/site";
import "./globals.css";

const title = "看山坏结局馆 · 决定可以提前彩排";
const description = "用知乎公开经历做参考，走完三幕再读档，对照两条路线的代价，带走一条现实验证动作。";

export const metadata: Metadata = {
  metadataBase: new URL(publicSiteUrl),
  title,
  description,
  icons: { icon: "/icon.svg" },
  openGraph: {
    title,
    description,
    url: "/",
    type: "website",
    locale: "zh_CN",
    images: [{ url: "/images/share-preview.png", width: 1200, height: 630, alt: "看山坏结局馆，决定可以提前彩排" }],
  },
  twitter: { card: "summary_large_image", title, description, images: ["/images/share-preview.png"] },
};

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
