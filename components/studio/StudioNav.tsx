"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/studio", label: "Reels", icon: "🎞️" },
  { href: "/studio/neu", label: "Reel-Maker", icon: "🎬" },
  { href: "/studio/posts", label: "Posts", icon: "🗓️" },
  { href: "/studio/zahlen", label: "Zahlen", icon: "📈" },
  { href: "/studio/figuren", label: "Figuren", icon: "🎭" },
];

/** Eigene Leiste des Bereichs „KI Influencer“ – ersetzt dort die Tab-Leiste des Portals */
export function StudioNav() {
  const path = usePathname();
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-card/95 backdrop-blur" style={{ paddingBottom: "env(safe-area-inset-bottom)" }} aria-label="KI Influencer">
      <ul className="mx-auto flex max-w-2xl">
        {TABS.map((t) => {
          const active = t.href === "/studio" ? path === "/studio" : path.startsWith(t.href);
          return (
            <li key={t.href} className="flex-1">
              <Link href={t.href} aria-current={active ? "page" : undefined} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs ${active ? "text-accent" : "text-muted"}`}>
                <span className="text-lg leading-none" aria-hidden>
                  {t.icon}
                </span>
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
