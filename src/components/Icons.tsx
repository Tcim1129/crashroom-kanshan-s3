export function Icon({ name, size = 20 }: { name: "arrow" | "rewind" | "film" | "close" | "download" | "check" | "pause" | "folder" | "external"; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    arrow: <><path d="M4 12h15M13 5l7 7-7 7" /></>,
    rewind: <><path d="m11 5-8 7 8 7V5Zm10 0-8 7 8 7V5Z" /></>,
    film: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4" /></>,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    download: <><path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4" /></>,
    check: <path d="m5 12 4 4L20 5" />,
    pause: <><path d="M8 4v16M16 4v16" /></>,
    folder: <path d="M3 6h7l2 3h9v11H3V6Z" />,
    external: <><path d="M13 4h7v7M20 4l-9 9M9 4H4v16h16v-5" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
