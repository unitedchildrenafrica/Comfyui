"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { studioPost, useStudio } from "@/components/studio/useStudio";
import { ErrorBox, Field, Select, Toggle } from "@/components/ui";
import { viewUrl } from "@/lib/client";
import { clipKey, postText } from "@/lib/studio";
import { type Post, byDate, monthWeeks, shiftMonth } from "@/lib/studioPosts";

type Draft = Pick<Post, "file" | "figureId" | "caption" | "hashtags" | "day" | "time" | "done"> & { id: string; createdAt: number };
const media = (f: Post["file"]) => ({ ...f, type: "output" });
const pad = (n: number) => String(n).padStart(2, "0");
/** Heute in der Zeit des Handys */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("de-DE", { weekday: "short", day: "numeric", month: "short" });
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00`).toLocaleDateString("de-DE", { month: "long", year: "numeric" });

function Editor({ initial, name, bio, onDone }: { initial: Draft; name: string; bio: string; onDone: () => void }) {
  const [p, setP] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setP((x) => ({ ...x, [k]: v }));
    setCopied(false);
  };
  const run = async (json: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await studioPost(json);
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const text = postText(p);
  return (
    <section className="card space-y-4 p-4" aria-label="Post bearbeiten">
      <div className="mx-auto max-w-64 overflow-hidden rounded-xl border border-line bg-bg">
        <div className="px-3 py-2">
          <p className="text-sm font-medium">{name}</p>
          <p className="text-xs text-muted">{bio}</p>
        </div>
        <video src={viewUrl(media(p.file)) + "#t=0.1"} controls playsInline preload="metadata" className="aspect-[9/16] w-full bg-black object-contain" />
        <p className="whitespace-pre-wrap break-words px-3 py-2 text-xs text-soft">{text}</p>
      </div>
      <Field label="Caption" hint="Der Hinweis „AI-generated character“ kommt immer automatisch dazu.">
        <textarea className="input" rows={3} value={p.caption} onChange={(e) => set("caption", e.target.value)} />
      </Field>
      <Field label="Hashtags">
        <input className="input" value={p.hashtags} autoCapitalize="none" onChange={(e) => set("hashtags", e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Tag">
          <input type="date" className="input" value={p.day} onChange={(e) => set("day", e.target.value)} />
        </Field>
        <Field label="Uhrzeit">
          <input type="time" className="input" value={p.time} onChange={(e) => set("time", e.target.value)} />
        </Field>
      </div>
      <Toggle checked={p.done} onChange={(v) => set("done", v)} label="Schon gepostet" />
      {error && <ErrorBox focus>{error}</ErrorBox>}
      <button type="button" className="btn btn-primary w-full" disabled={busy} onClick={() => run({ action: "post", post: p })}>
        {busy ? "Speichert …" : "Speichern"}
      </button>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() =>
            navigator.clipboard.writeText(text).then(
              () => setCopied(true),
              () => setError("Kopieren nicht möglich – der Browser erlaubt den Zugriff auf die Zwischenablage nicht"),
            )
          }
        >
          {copied ? "Kopiert" : "Text kopieren"}
        </button>
        <a className="btn btn-ghost" href={viewUrl(media(p.file), { download: "1" })}>
          Video laden
        </a>
        <button type="button" className="btn btn-ghost" onClick={onDone}>
          Schließen
        </button>
        {p.id && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => window.confirm("Diesen Post löschen? Das Reel bleibt.") && run({ action: "post-delete", id: p.id })}>
            Post löschen
          </button>
        )}
      </div>
    </section>
  );
}

function Posts() {
  const params = useSearchParams();
  const { data, error, load } = useStudio();
  const [figure, setFigure] = useState("");
  const [month, setMonth] = useState("");
  const [now, setNow] = useState("");
  const [day, setDay] = useState("");
  const [edit, setEdit] = useState<Draft | null>(null);
  const editor = useRef<HTMLDivElement>(null);

  // erst im Browser – der Server kennt die Zeitzone des Handys nicht
  useEffect(() => {
    const t = today();
    setNow(t);
    setMonth(t.slice(0, 7));
  }, []);

  // ?folder&name&job aus der Reels-Galerie: vorhandenen Post öffnen oder einen neuen vorbereiten
  const opened = useRef(false);
  useEffect(() => {
    const name = params.get("name");
    if (!data || opened.current || !name) return;
    opened.current = true;
    const job = params.get("job") ?? "";
    const file = { subfolder: params.get("folder") ?? "", filename: name, promptId: job };
    const reel = data.reels.find((r) => r.videoJobs.includes(job));
    setEdit(
      data.posts.find((p) => clipKey(p.file) === clipKey(file)) ?? { id: "", createdAt: 0, file, figureId: file.subfolder.split("/")[1] ?? "", caption: reel?.draft.caption ?? "", hashtags: reel?.draft.hashtags ?? "", day: "", time: "", done: false },
    );
  }, [data, params]);
  useEffect(() => {
    if (edit) editor.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [edit]);

  const posts = useMemo(() => (data?.posts ?? []).filter((p) => !figure || p.figureId === figure).sort(byDate), [data, figure]);
  const shown = day ? posts.filter((p) => p.day === day) : posts;
  const open = shown.filter((p) => !p.done);
  const figureOf = (id: string) => data?.figures.find((f) => f.id === id);

  return (
    <main className="page">
      <h1 className="px-1 text-lg font-semibold">Posts</h1>
      {error && <ErrorBox>{error}</ErrorBox>}
      {data && <Select value={figure} onChange={setFigure} options={[{ value: "", label: "Alle Figuren" }, ...data.figures.map((f) => ({ value: f.id, label: f.name }))]} />}

      {month && (
        <section className="card p-3" aria-label="Kalender">
          <div className="flex items-center justify-between">
            <button type="button" className="btn btn-ghost px-4" aria-label="Vorheriger Monat" onClick={() => setMonth(shiftMonth(month, -1))}>
              ‹
            </button>
            <h2 className="font-semibold">{monthLabel(month)}</h2>
            <button type="button" className="btn btn-ghost px-4" aria-label="Nächster Monat" onClick={() => setMonth(shiftMonth(month, 1))}>
              ›
            </button>
          </div>
          <div className="mt-2 grid grid-cols-7 gap-1 text-center text-xs text-muted">
            {["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((d) => (
              <span key={d}>{d}</span>
            ))}
            {monthWeeks(month)
              .flat()
              .map((d, i) => {
                if (!d) return <span key={i} />;
                const n = posts.filter((p) => p.day === d).length;
                const on = d === day;
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    aria-label={`${dayLabel(d)}, ${n} ${n === 1 ? "Post" : "Posts"}`}
                    onClick={() => setDay(on ? "" : d)}
                    className={`flex min-h-11 flex-col items-center justify-center rounded-lg text-sm ${on ? "bg-accent text-white" : d === now ? "border border-accent text-text" : "text-soft"}`}
                  >
                    {Number(d.slice(8))}
                    {n > 0 && <span className={`text-[11px] leading-none ${on ? "text-white" : "text-accent"}`}>{n}</span>}
                  </button>
                );
              })}
          </div>
        </section>
      )}

      {edit && (
        <div ref={editor} className="scroll-mt-3">
          <Editor
            key={edit.id || clipKey(edit.file)}
            initial={edit}
            name={figureOf(edit.figureId)?.name ?? edit.figureId}
            bio={figureOf(edit.figureId)?.bio ?? ""}
            onDone={() => {
              setEdit(null);
              load();
            }}
          />
        </div>
      )}

      {data && shown.length === 0 && !edit && (
        <div className="card space-y-3 p-4 text-sm text-muted">
          <p>{day ? `Am ${dayLabel(day)} ist nichts geplant.` : "Noch keine Posts. Öffne ein Reel und tipp auf „Post“."}</p>
          {!day && (
            <Link href="/studio" className="btn btn-ghost w-full">
              Zu den Reels
            </Link>
          )}
        </div>
      )}
      {shown.length > 0 && (
        <ul className="space-y-2">
          {shown.map((p) => (
            <li key={p.id}>
              <button type="button" className="card flex w-full items-center gap-3 p-2 text-left" onClick={() => setEdit(p)}>
                <video src={viewUrl(media(p.file)) + "#t=0.1"} muted playsInline preload="metadata" className="aspect-[9/16] w-14 shrink-0 rounded-lg bg-black object-cover" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{p.caption || p.file.filename}</span>
                  <span className="block text-xs text-muted">
                    {figureOf(p.figureId)?.name ?? p.figureId} · {p.day ? `${dayLabel(p.day)}${p.time ? `, ${p.time}` : ""}` : "ohne Termin"}
                    {p.done ? " · gepostet" : ""}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open.length > 0 && (
        <a className="btn btn-ghost w-full" href={`/api/studio/export?ids=${open.map((p) => p.id).join(",")}`}>
          {open.length === 1 ? "1 offenen Post" : `${open.length} offene Posts`} als ZIP laden
        </a>
      )}
    </main>
  );
}

export default function PostsPage() {
  return (
    <Suspense>
      <Posts />
    </Suspense>
  );
}
