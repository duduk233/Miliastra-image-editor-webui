import type { ReactNode } from "react";

const paths: Record<string, ReactNode> = {
  group: <><rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="3 3" /><rect x="7" y="7" width="10" height="10" rx="1" /></>,
  ungroup: <><path d="M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5" /><rect x="7" y="7" width="10" height="10" rx="1" /></>,
  folder: <path d="M3 7V5a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  folderOpen: <><path d="M3 12V5a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v2" /><path d="M5 10h15a1 1 0 0 1 1 1.3l-2 7.3A2 2 0 0 1 17 20H5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z" /></>,
  folderPlus: <><path d="M3 7V5a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /><path d="M12 10v7m-3.5-3.5h7" /></>,
  chevron: <path d="m9 5 7 7-7 7" />,
  rename: <><path d="m15 4 5 5M4 16 16 4a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /><path d="M12 21h9" /></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
  eyeOff: <><path d="m3 3 18 18M10 5.2c.6-.1 1.3-.2 2-.2 6.5 0 10 7 10 7s-1 2-3 3.9M6 6.4A20 20 0 0 0 2 12s3.5 7 10 7c1.9 0 3.5-.6 5-1.4" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>,
  unlock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.5-2" /></>,
  root: <path d="m8 4-5 5 5 5M3 9h11a5 5 0 0 1 5 5v6" />,
  rectangle: <rect x="4" y="4" width="16" height="16" rx="2" />,
  ellipse: <circle cx="12" cy="12" r="8" />,
  triangle: <path d="m12 3 10 17H2L12 3Z" />,
  four_point_star: <path d="m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3 3-7Z" />,
  five_point_star: <path d="m12 2 3 6.5 7 1-5 5 1.2 7L12 18l-6.2 3.5 1.2-7-5-5 7-1L12 2Z" />,
  ring: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /></>,
  textbox: <path d="M4 7V4h16v3M12 4v16m-4 0h8" />,
  image: <><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8" cy="8" r="1.5" /><path d="m21 15-5-5L5 21" /></>,
  prefab: <><path d="m12 3 9 5v8l-9 5-9-5V8l9-5Zm0 9 9-4M3 8l9 4v9" /></>,
  other: <path d="m12 3 9 9-9 9-9-9 9-9Z" />,
};

export function LayerIcon({ name, size = 16 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {paths[name] ?? paths.other}
  </svg>;
}
