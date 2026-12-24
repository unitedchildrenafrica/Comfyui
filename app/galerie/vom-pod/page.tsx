"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ErrorBox, ProgressBar, Toggle, WarnBox } from "@/components/ui";
import { api, type ApiError } from "@/lib/client";
import { type PodFolders, type PodRestoreJob, formatBytes } from "@/lib/podRestore";

const podName = (p: { id: string; gpu?: string }) => `${p.id}${p.gpu ? ` (${p.gpu})` : ""}`;
const files = (n: number) => `${n} ${n === 1 ? "Datei" : "Dateien"}`;

export default function PodRestorePage() {
  const [pods, setPods] = useState<PodFolders[] | null>(null);
  const [server, setServer] = useState(true);
  const [job, setJob] = useState<PodRestoreJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ server: boolean; pods: PodFolders[]; job: PodRestoreJob | null }>("/api/restore/pod");
      setServer(r.server);
      setPods(r.pods);
      setJob(r.job);
    } catch (err) {
      setError((err as ApiError).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  // Fortschritt abfragen, solange etwas läuft; am Ende die Ordnerliste neu laden
  const running = !!job?.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(async () => {
      try {
        const r = await api<{ job: PodRestoreJob | null }>("/api/restore/pod?job=1");
        setJob(r.job);
        if (!r.job?.running) load();
      } catch {}
    }, 2000);
    return () => clearInterval(t);
  }, [running, load]);

  const start = async (pod: PodFolders, folder: string, count: number, bytes: number) => {
    if (!window.confirm(`Ordner „${folder}“ vom Pod ${pod.id} zurück auf den Server holen?\n\n${files(count)}, ${formatBytes(bytes)}. Was hier schon liegt, wird übersprungen.`)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ job: PodRestoreJob }>("/api/restore/pod", { method: "POST", json: { pod: pod.id, folder } });
      setJob(r.job);
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const done = job ? job.fetched + job.present + job.failedCount : 0;

  return (
    <main className="page">
      <div className="flex items-center justify-between px-1">
        <h1 className="text-lg font-semibold">Vom Pod zurückholen</h1>
        <Link href="/galerie" className="text-sm text-accent underline">
          ← Galerie
        </Link>
      </div>
      <p className="px-1 text-sm text-muted">
        Löschen in der Galerie entfernt nur die Kopie auf dem Server. Auf dem Pod, der die Bilder und Videos erzeugt hat, liegen sie weiter – solange es diesen Pod
        gibt. Von dort lassen sie sich hier wieder holen.
      </p>

      {error && <ErrorBox>{error}</ErrorBox>}
      {!server && <WarnBox>Diese App läuft direkt auf dem Pod – hier gibt es keine zweite Kopie, aus der sich etwas zurückholen ließe.</WarnBox>}

      {job && (
        <section className="card space-y-2 p-3 text-sm" data-testid="restore-job">
          <p className="font-medium">
            {job.running ? "Wird geholt" : job.error ? "Abgebrochen" : "Fertig"}: „{job.folder}“
          </p>
          {job.total > 0 && <ProgressBar value={done} max={job.total} />}
          {job.total > 0 && (
            <p className="text-muted">
              {done} / {files(job.total)} · {formatBytes(job.bytesDone)} von {formatBytes(job.bytes)}
            </p>
          )}
          {job.error && <p className="text-red-300">{job.error}</p>}
          {!job.running && !job.error && (
            <p className={job.failedCount ? "text-amber-300" : "text-emerald-300"}>
              {job.fetched} geholt{job.present ? `, ${job.present} lagen schon hier` : ""}
              {job.failedCount ? `, ${job.failedCount} fehlgeschlagen – nochmal starten holt nur die fehlenden` : ""}.{" "}
              <Link href="/galerie" className="text-accent underline">
                Zur Galerie
              </Link>
            </p>
          )}
          {job.failed.map((f) => (
            <p key={f.file} className="break-all text-red-300">
              ✗ {f.file}: {f.error}
            </p>
          ))}
          {job.running && <p className="text-muted">Läuft auf dem Server weiter, auch wenn du die Seite schließt.</p>}
        </section>
      )}

      {server && <Toggle checked={onlyMissing} onChange={setOnlyMissing} label="Nur Ordner, von denen hier etwas fehlt" />}

      {server && pods === null && !error && <p className="px-1 text-sm text-muted">Lade …</p>}
      {server && pods?.length === 0 && <WarnBox>Kein Pod verbunden. Zurückholen geht nur, solange der Pod läuft, auf dem die Dateien entstanden sind.</WarnBox>}

      {pods?.map((p) => {
        const rows = p.folders.filter((f) => f.folder.split("/").length <= 2 && (!onlyMissing || f.here < f.files));
        return (
          <section key={p.id} className="card space-y-2 p-3">
            <h2 className="text-sm font-medium">Pod {podName(p)}</h2>
            {p.error && <p className="text-sm text-red-300">{p.error}</p>}
            {!p.error && rows.length === 0 && (
              <p className="text-sm text-muted">{p.folders.length ? "Alles, was auf diesem Pod liegt, ist auch auf dem Server." : "Auf diesem Pod liegen keine Bilder oder Videos."}</p>
            )}
            <ul className="divide-y divide-line">
              {rows.map((f) => {
                const sub = f.folder.includes("/");
                return (
                  <li key={f.folder} className={`flex items-center gap-3 py-2 ${sub ? "pl-4" : ""}`}>
                    <div className="min-w-0 flex-1">
                      <p className="break-all text-sm">{sub ? f.folder.split("/").slice(1).join("/") : f.folder}</p>
                      <p className="text-xs text-muted">
                        Pod: {files(f.files)}, {formatBytes(f.bytes)} ·{" "}
                        <span className={f.here === 0 ? "text-red-300" : f.here < f.files ? "text-amber-300" : "text-emerald-300"}>
                          {f.here === 0 ? "fehlt auf dem Server" : `Server: ${f.here}`}
                        </span>
                      </p>
                    </div>
                    <button type="button" className="btn btn-primary shrink-0" disabled={busy || running} onClick={() => start(p, f.folder, f.files, f.bytes)}>
                      Zurückholen
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </main>
  );
}
