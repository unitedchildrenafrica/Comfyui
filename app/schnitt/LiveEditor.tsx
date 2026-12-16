"use client";

import { type Ref, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { viewUrl } from "@/lib/client";
import { type CutClip, cleanTrim, clipSeconds } from "@/lib/cut";

// Live-Schnitt: spielt die Clips nacheinander ab, ohne zu exportieren. Zwei Videoelemente wechseln
// sich ab – das nächste ist schon geladen, damit der Übergang nicht hakt. Darunter die Timeline:
// Die Linie in der Mitte steht fest, der Streifen läuft darunter durch (wischen = spulen).

export interface LiveEditorHandle {
  /** an den Anfang dieses Clips springen */
  jump: (key: string) => void;
  pause: () => void;
}

interface Seg {
  key: string;
  /** Beginn im Schnitt (s) */
  offset: number;
  len: number;
  /** Stelle in der Datei (s) */
  start: number;
  end: number;
}

/** Pixel je Sekunde */
const ZOOMS = [5, 9, 16, 28, 48, 80];
const TILE = 64;
const DRAG_W = 58;
const TRACK_H = 60;
const newKey = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const clock = (t: number) => {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")},${Math.floor((s * 10) % 10)}`;
};

export const thumbUrl = (c: { filename: string; subfolder: string }, t: number) =>
  `/api/cuts/thumb?${new URLSearchParams({ filename: c.filename, subfolder: c.subfolder, t: String(Math.max(0, Math.round(t * 2) / 2)) })}`;

/** Vorschaubild eines Clips: kleines JPEG vom Server, ersatzweise das Video selbst (lädt nur die Kopfdaten) */
export function ClipThumb({ clip, t = 0, className, onDuration }: { clip: CutClip; t?: number; className?: string; onDuration?: (seconds: number) => void }) {
  const [video, setVideo] = useState(false);
  if (video) {
    return (
      <video
        src={viewUrl(clip) + `#t=${Math.max(0.1, t)}`}
        muted
        playsInline
        preload="metadata"
        className={className}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) onDuration?.(d);
        }}
      />
    );
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={thumbUrl(clip, t)} alt="" loading="lazy" draggable={false} className={className} onError={() => setVideo(true)} />;
}

export function LiveEditor({
  clips,
  thumbs,
  onChange,
  onCurrent,
  onDuration,
  ref,
}: {
  clips: CutClip[];
  /** Server kann Vorschaubilder liefern (ffmpeg da) */
  thumbs: boolean;
  onChange: (next: CutClip[]) => void;
  onCurrent?: (key: string | null) => void;
  onDuration?: (key: string, seconds: number) => void;
  ref?: Ref<LiveEditorHandle>;
}) {
  const [playing, setPlaying] = useState(false);
  const [curKey, setCurKey] = useState<string | null>(null);
  const [zoom, setZoom] = useState(2);
  const [half, setHalf] = useState(0);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [exact, setExact] = useState(false);
  const [big, setBig] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const pps = ZOOMS[zoom];

  const segs = useMemo(() => {
    let offset = 0;
    return clips.map((c): Seg => {
      // Länge noch unbekannt (ohne ffmpeg, Kopfdaten nicht geladen): vorläufig 3 s
      const len = Math.max(0.05, clipSeconds(c) ?? 3);
      const s = { key: c.key, offset, len, start: c.start, end: c.start + len };
      offset += len;
      return s;
    });
  }, [clips]);
  const total = segs.length ? segs[segs.length - 1].offset + segs[segs.length - 1].len : 0;

  // Alles, was die Abspiel-Schleife und die Zeiger-Ereignisse brauchen, liegt in Refs: Die laufen
  // zwischen zwei Renderings weiter und dürfen nie einen alten Stand sehen.
  const clipsRef = useRef(clips);
  const segsRef = useRef(segs);
  const totalRef = useRef(total);
  const ppsRef = useRef(pps);
  const onChangeRef = useRef(onChange);
  const onCurrentRef = useRef(onCurrent);
  clipsRef.current = clips;
  segsRef.current = segs;
  totalRef.current = total;
  ppsRef.current = pps;
  onChangeRef.current = onChange;
  onCurrentRef.current = onCurrent;

  const vidA = useRef<HTMLVideoElement>(null);
  const vidB = useRef<HTMLVideoElement>(null);
  const activeIx = useRef(0);
  const act = () => (activeIx.current === 0 ? vidA.current : vidB.current);
  const sby = () => (activeIx.current === 0 ? vidB.current : vidA.current);
  /** Wo die Linie steht: Clip + Stelle in dessen Datei – bleibt beim Umsortieren am Clip hängen */
  const pos = useRef<{ key: string | null; local: number }>({ key: null, local: 0 });
  const curKeyRef = useRef<string | null>(null);
  const lastTime = useRef(0);
  const playingRef = useRef(false);
  const raf = useRef(0);
  const track = useRef<HTMLDivElement>(null);
  const timeLabel = useRef<HTMLSpanElement>(null);
  const userScroll = useRef(false);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekRaf = useRef(0);
  const drag = useRef<string | null>(null);
  const dragX = useRef(0);
  const press = useRef<{ stop: () => void } | null>(null);
  const justDragged = useRef(false);
  const blocks = useRef(new Map<string, HTMLDivElement>());
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const segIndex = () => segsRef.current.findIndex((s) => s.key === pos.current.key);
  const timeNow = () => {
    const s = segsRef.current[segIndex()];
    return s ? s.offset + clamp(pos.current.local - s.start, 0, s.len) : 0;
  };
  const say = (text: string) => {
    setHint(text);
    if (hintTimer.current) clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => setHint(null), 3500);
  };

  function show() {
    [vidA.current, vidB.current].forEach((el, k) => {
      if (!el) return;
      const on = k === activeIx.current;
      el.style.opacity = on ? "1" : "0";
      el.style.zIndex = on ? "2" : "1";
    });
  }

  /** Clip an einer Stelle in ein Videoelement legen (lädt nur, wenn es eine andere Datei ist) */
  function load(el: HTMLVideoElement | null, clip: CutClip, local: number) {
    if (!el) return;
    const url = viewUrl(clip);
    el.dataset.want = String(local);
    if (el.dataset.url !== url) {
      el.dataset.url = url;
      el.dataset.key = clip.key;
      el.src = `${url}#t=${local.toFixed(3)}`;
      el.load();
    } else if (el.readyState >= 1 && Math.abs(el.currentTime - local) > 0.03) el.currentTime = local;
  }

  /** gleiche Datei und nahtlos anschließend (z. B. nach „Teilen“) → kein Wechsel des Videoelements nötig */
  const contiguous = (i: number) => {
    const a = clipsRef.current[i];
    const b = clipsRef.current[i + 1];
    return !!a && !!b && viewUrl(a) === viewUrl(b) && Math.abs(b.start - segsRef.current[i].end) < 0.05;
  };

  /** den nächsten Clip, der ein anderes Videoelement braucht, schon ins wartende Element laden */
  function preload(i: number) {
    let k = i + 1;
    while (k < clipsRef.current.length && contiguous(k - 1)) k++;
    const n = clipsRef.current[k];
    if (n) load(sby(), n, n.start);
  }

  function paint() {
    const t = timeNow();
    lastTime.current = t;
    if (timeLabel.current) timeLabel.current.textContent = `${clock(t)} / ${clock(totalRef.current)}`;
    if (track.current && !userScroll.current && !drag.current) track.current.scrollLeft = t * ppsRef.current;
  }

  function setCurrent(key: string | null) {
    if (curKeyRef.current === key) return;
    curKeyRef.current = key;
    setCurKey(key);
    onCurrentRef.current?.(key);
  }

  /** Linie auf Clip i an die Stelle local setzen */
  function place(i: number, local: number) {
    const s = segsRef.current[i];
    const c = clipsRef.current[i];
    if (!s || !c) return;
    pos.current = { key: s.key, local: clamp(local, s.start, s.end) };
    setCurrent(s.key);
    load(act(), c, pos.current.local);
    preload(i);
    if (playingRef.current) startActive();
    paint();
  }

  function seekTime(t: number) {
    const list = segsRef.current;
    if (!list.length) return;
    const time = clamp(t, 0, totalRef.current);
    let i = list.findIndex((s) => time < s.offset + s.len);
    if (i < 0) i = list.length - 1;
    place(i, list[i].start + (time - list[i].offset));
  }

  function pause() {
    playingRef.current = false;
    setPlaying(false);
    cancelAnimationFrame(raf.current);
    vidA.current?.pause();
    vidB.current?.pause();
  }

  /** iOS erlaubt Ton nur nach einem Tippen – und zwar je Videoelement. Bricht das ab, hält die Wiedergabe an. */
  function startActive() {
    const a = act();
    if (!a) return;
    a.muted = false;
    a.play().catch((err: Error) => {
      if (err?.name === "NotAllowedError") pause();
    });
  }

  /** Beim Tippen auf ▶ auch das wartende Element einmal anstoßen, damit es später von selbst starten darf */
  function unlock() {
    const b = sby();
    if (!b || b.dataset.unlocked || !b.dataset.url) return;
    b.dataset.unlocked = "1";
    b.muted = true;
    b.play().then(
      () => {
        if (sby() === b) {
          b.pause();
          const want = Number(b.dataset.want);
          if (Number.isFinite(want)) b.currentTime = want;
        }
        b.muted = false;
      },
      () => {
        b.muted = false;
        delete b.dataset.unlocked;
      },
    );
  }

  function play() {
    if (!segsRef.current.length) return;
    if (segIndex() < 0 || timeNow() >= totalRef.current - 0.05) seekTime(0);
    playingRef.current = true;
    setPlaying(true);
    startActive();
    unlock();
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(tick);
  }

  function advance(i: number) {
    const n = i + 1;
    const next = clipsRef.current[n];
    if (!next) {
      pos.current.local = segsRef.current[i].end;
      pause();
      paint();
      return;
    }
    if (contiguous(i)) {
      // dieselbe Datei läuft einfach weiter
      pos.current = { key: next.key, local: act()?.currentTime ?? next.start };
      setCurrent(next.key);
    } else {
      const old = act();
      const b = sby();
      load(b, next, next.start);
      activeIx.current = 1 - activeIx.current;
      show();
      pos.current = { key: next.key, local: next.start };
      setCurrent(next.key);
      startActive();
      old?.pause();
      preload(n);
    }
    paint();
    raf.current = requestAnimationFrame(tick);
  }

  function tick() {
    if (!playingRef.current) return;
    const i = segIndex();
    const s = segsRef.current[i];
    const a = act();
    if (!s || !a) return pause();
    if (a.readyState >= 1 && !a.seeking) {
      const ct = a.currentTime;
      const endAt = Math.min(s.end, Number.isFinite(a.duration) ? a.duration : s.end);
      if (ct >= s.start - 0.2) pos.current.local = clamp(ct, s.start, s.end);
      if (a.ended || ct >= endAt - 0.035) return advance(i);
    }
    paint();
    raf.current = requestAnimationFrame(tick);
  }

  useImperativeHandle(ref, () => ({
    jump: (key: string) => {
      const i = segsRef.current.findIndex((s) => s.key === key);
      if (i >= 0) place(i, segsRef.current[i].start);
    },
    pause,
  }));

  // Clips geändert (sortiert, gekürzt, gelöscht …): Die Linie bleibt an ihrem Clip; ist der weg, an ihrer Zeit
  useEffect(() => {
    if (!clips.length) {
      pause();
      pos.current = { key: null, local: 0 };
      setCurrent(null);
      for (const el of [vidA.current, vidB.current]) {
        if (el?.dataset.url) {
          delete el.dataset.url;
          el.removeAttribute("src");
          el.load();
        }
      }
      paint();
      return;
    }
    const i = segIndex();
    if (i < 0) seekTime(Math.min(lastTime.current, total - 0.01));
    else place(i, clamp(pos.current.local, segs[i].start, segs[i].end - 0.01));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips]);

  useEffect(() => {
    paint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pps, half]);

  // Ziehen begonnen/beendet: Streifen so schieben, dass der Clip unter dem Finger bleibt bzw. wieder zur Zeit passt
  useEffect(() => {
    const tr = track.current;
    if (!tr) return;
    if (dragKey) {
      const i = clipsRef.current.findIndex((c) => c.key === dragKey);
      tr.scrollLeft = half + i * DRAG_W + DRAG_W / 2 - (dragX.current - tr.getBoundingClientRect().left);
    } else paint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragKey]);

  useEffect(() => {
    const tr = track.current;
    if (!tr) return;
    const measure = () => setHalf(Math.floor(tr.clientWidth / 2));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(tr);
    // Mausrad: auch senkrechtes Drehen spult
    const wheel = (e: WheelEvent) => {
      if (drag.current) return;
      e.preventDefault();
      userScroll.current = true;
      tr.scrollLeft += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      settle();
    };
    // Beim Ziehen eines Clips darf der Streifen nicht mitscrollen
    const touchMove = (e: TouchEvent) => {
      if (drag.current && e.cancelable) e.preventDefault();
    };
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.code !== "Space" || (el && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName))) return;
      e.preventDefault();
      if (playingRef.current) pause();
      else play();
    };
    tr.addEventListener("wheel", wheel, { passive: false });
    tr.addEventListener("touchmove", touchMove, { passive: false });
    window.addEventListener("keydown", key);
    return () => {
      ro.disconnect();
      tr.removeEventListener("wheel", wheel);
      tr.removeEventListener("touchmove", touchMove);
      window.removeEventListener("keydown", key);
      cancelAnimationFrame(raf.current);
      cancelAnimationFrame(seekRaf.current);
      press.current?.stop();
      playingRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Timeline: wischen = spulen -------------------------------------------------------
  /** kurz nach dem letzten Scroll-Ereignis gilt das Wischen als beendet (Nachlaufen eingeschlossen) */
  function settle() {
    if (idle.current) clearTimeout(idle.current);
    idle.current = setTimeout(() => {
      userScroll.current = false;
      paint();
    }, 220);
  }

  function onScroll() {
    if (!userScroll.current || drag.current) return;
    settle();
    if (playingRef.current) pause();
    cancelAnimationFrame(seekRaf.current);
    seekRaf.current = requestAnimationFrame(() => {
      if (track.current && userScroll.current) seekTime(track.current.scrollLeft / ppsRef.current);
    });
  }

  // --- Timeline: lange drücken und ziehen = verschieben ------------------------------------
  function blockDown(e: React.PointerEvent, key: string) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    press.current?.stop();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const timer = setTimeout(() => {
      pause();
      drag.current = key;
      dragX.current = x0;
      justDragged.current = true;
      setDragKey(key);
      navigator.vibrate?.(12);
    }, 380);
    const move = (ev: PointerEvent) => {
      if (!drag.current) {
        // bewegt, bevor das lange Drücken griff → das ist Spulen
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) stop();
        return;
      }
      const list = clipsRef.current;
      const from = list.findIndex((c) => c.key === key);
      if (from < 0) return;
      let to = from;
      for (let i = 0; i < list.length; i++) {
        const r = blocks.current.get(list[i].key)?.getBoundingClientRect();
        if (!r) continue;
        if ((i === 0 && ev.clientX < r.left) || (ev.clientX >= r.left && ev.clientX <= r.right) || (i === list.length - 1 && ev.clientX > r.right)) {
          to = i;
          break;
        }
      }
      if (to !== from) {
        const next = [...list];
        const [item] = next.splice(from, 1);
        next.splice(to, 0, item);
        clipsRef.current = next;
        onChangeRef.current(next);
      }
      const tr = track.current;
      if (tr) {
        const box = tr.getBoundingClientRect();
        if (ev.clientX < box.left + 36) tr.scrollLeft -= 10;
        else if (ev.clientX > box.right - 36) tr.scrollLeft += 10;
      }
    };
    const stop = () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      press.current = null;
      if (drag.current) {
        drag.current = null;
        // das Zurückklappen des Streifens löst Scroll-Ereignisse aus – die sind kein Spulen
        userScroll.current = false;
        if (idle.current) clearTimeout(idle.current);
        setDragKey(null);
        // das Loslassen löst noch ein „click“ aus – nicht als Antippen werten
        setTimeout(() => (justDragged.current = false), 350);
      }
    };
    press.current = { stop };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  // --- Bearbeiten: immer der Clip unter der Linie ------------------------------------------
  const curIx = clips.findIndex((c) => c.key === curKey);
  const cur = curIx >= 0 ? clips[curIx] : null;

  function edit(fn: (i: number, c: CutClip, s: Seg, at: number) => CutClip[] | string) {
    const i = segIndex();
    const c = clipsRef.current[i];
    const s = segsRef.current[i];
    if (!c || !s) return;
    pause();
    const at = Math.round(pos.current.local * 100) / 100;
    const next = fn(i, c, s, at);
    if (typeof next === "string") return say(next);
    clipsRef.current = next;
    onChangeRef.current(next);
  }
  const swapAt = (i: number, ...put: CutClip[]) => [...clipsRef.current.slice(0, i), ...put, ...clipsRef.current.slice(i + 1)];

  const split = () =>
    edit((i, c, s, at) => {
      if (at - s.start < 0.1 || s.end - at < 0.1) return "Zum Teilen die Linie mitten in den Clip schieben.";
      const second = { ...c, key: newKey(), start: at, end: c.end };
      pos.current = { key: second.key, local: at };
      return swapAt(i, { ...c, end: at }, second);
    });
  const startHere = () =>
    edit((i, c, s, at) => {
      if (s.end - at < 0.1) return "Die Linie steht am Ende des Clips – weiter vorne ansetzen.";
      if (at - s.start < 0.03) return "Die Linie steht schon am Anfang des Clips.";
      return swapAt(i, { ...c, ...cleanTrim(at, c.end, c.duration) });
    });
  const endHere = () =>
    edit((i, c, s, at) => {
      if (at - s.start < 0.1) return "Die Linie steht am Anfang des Clips – weiter hinten ansetzen.";
      if (s.end - at < 0.03) return "Die Linie steht schon am Ende des Clips.";
      return swapAt(i, { ...c, ...cleanTrim(c.start, at, c.duration) });
    });
  const duplicate = () => edit((i, c) => swapAt(i, c, { ...c, key: newKey() }));
  const remove = () => edit((i) => swapAt(i));
  const setTrim = (start: number, end: number | null) => edit((i, c) => swapAt(i, { ...c, ...cleanTrim(start, end, c.duration) }));
  const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));

  const meta = (el: HTMLVideoElement) => {
    const want = Number(el.dataset.want);
    if (Number.isFinite(want) && Math.abs(el.currentTime - want) > 0.05) el.currentTime = want;
    if (el.dataset.key && Number.isFinite(el.duration) && el.duration > 0) {
      const c = clipsRef.current.find((x) => x.key === el.dataset.key);
      if (c && !c.duration) onDuration?.(c.key, el.duration);
    }
  };
  const videoClass = "absolute inset-0 h-full w-full object-contain transition-none";

  return (
    <div className="card overflow-hidden" data-testid="live-editor">
      <div className={`relative w-full bg-black ${big ? "h-[58vh]" : "aspect-video max-h-[36vh]"}`} onClick={() => (playing ? pause() : play())}>
        <video ref={vidA} playsInline preload="auto" className={videoClass} style={{ opacity: 1, zIndex: 2 }} onLoadedMetadata={(e) => meta(e.currentTarget)} data-testid="live-video" />
        <video ref={vidB} playsInline preload="auto" className={videoClass} style={{ opacity: 0, zIndex: 1 }} onLoadedMetadata={(e) => meta(e.currentTarget)} data-testid="live-video" />
        {!playing && clips.length > 0 && (
          <span className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/60 pl-1 text-2xl">▶</span>
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 px-2 py-1.5">
        <button type="button" className="btn btn-primary min-h-10 w-12 shrink-0 px-0 text-lg" onClick={() => (playing ? pause() : play())} disabled={!clips.length} aria-label={playing ? "Pause" : "Abspielen"}>
          {playing ? "⏸" : "▶"}
        </button>
        <div className="min-w-0 flex-1">
          <span ref={timeLabel} className="block text-sm tabular-nums" data-testid="live-time">
            0:00,0 / {clock(total)}
          </span>
          <span className="block truncate text-xs text-muted" data-testid="live-clip">
            {cur ? `Clip ${curIx + 1} / ${clips.length} · ${cur.label}` : "–"}
          </span>
        </div>
        <button type="button" className="btn btn-ghost min-h-10 w-10 shrink-0 px-0" onClick={() => setZoom((z) => Math.max(0, z - 1))} disabled={zoom === 0} aria-label="Timeline verkleinern">
          −
        </button>
        <button type="button" className="btn btn-ghost min-h-10 w-10 shrink-0 px-0" onClick={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))} disabled={zoom === ZOOMS.length - 1} aria-label="Timeline vergrößern">
          +
        </button>
        <button type="button" className="btn btn-ghost min-h-10 w-10 shrink-0 px-0" onClick={() => setBig((b) => !b)} aria-label={big ? "Video kleiner" : "Video größer"}>
          {big ? "▾" : "▴"}
        </button>
      </div>

      <div className="relative border-y border-line bg-bg">
        <div
          ref={track}
          data-testid="timeline"
          className="no-scrollbar select-none overflow-x-auto overflow-y-hidden"
          style={{ touchAction: "pan-x", WebkitTouchCallout: "none", overscrollBehaviorX: "contain" }}
          onScroll={onScroll}
          onTouchStart={() => {
            userScroll.current = true;
            if (idle.current) clearTimeout(idle.current);
          }}
          onTouchEnd={settle}
          onTouchCancel={settle}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="flex py-1" style={{ width: "max-content", paddingLeft: half, paddingRight: half, height: TRACK_H }}>
            {clips.map((c, i) => {
              const w = dragKey ? DRAG_W : segs[i].len * pps;
              const tiles = dragKey ? 1 : Math.min(40, Math.max(1, Math.ceil(w / TILE)));
              return (
                <div
                  key={c.key}
                  ref={(el) => {
                    if (el) blocks.current.set(c.key, el);
                    else blocks.current.delete(c.key);
                  }}
                  data-testid="tl-clip"
                  className="h-full shrink-0 px-px"
                  style={{ width: w }}
                  onPointerDown={(e) => blockDown(e, c.key)}
                  onClick={() => {
                    if (justDragged.current) return;
                    userScroll.current = false;
                    pause();
                    place(i, segsRef.current[i].start);
                  }}
                >
                  <div className={`relative h-full overflow-hidden rounded-md bg-card ${dragKey === c.key ? "opacity-70" : ""}`}>
                    {thumbs ? (
                      Array.from({ length: tiles }, (_, k) => (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          key={k}
                          src={thumbUrl(c, Math.min(c.start + (k * TILE) / pps, Math.max(c.start, segs[i].end - 0.2)))}
                          alt=""
                          loading="lazy"
                          draggable={false}
                          className="pointer-events-none absolute top-0 h-full object-cover"
                          style={{ left: k * TILE, width: TILE }}
                          onError={(e) => (e.currentTarget.style.visibility = "hidden")}
                        />
                      ))
                    ) : (
                      <ClipThumb clip={c} t={c.start} className="pointer-events-none absolute left-0 top-0 h-full object-cover" />
                    )}
                    {/* Rahmen über den Bildern: der Clip unter der Linie ist hervorgehoben */}
                    <span className={`pointer-events-none absolute inset-0 rounded-md ring-inset ${dragKey === c.key ? "ring-2 ring-white" : c.key === curKey ? "ring-[3px] ring-accent" : "ring-1 ring-black/60"}`} data-current={c.key === curKey ? "1" : undefined} />
                    <span className="pointer-events-none absolute left-0.5 top-0.5 max-w-[calc(100%-4px)] truncate rounded bg-black/70 px-1 text-[10px] leading-4">
                      {i + 1}
                      {w > 70 ? ` · ${c.label}` : ""}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div className="pointer-events-none absolute inset-y-0 left-1/2 z-10 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_4px_rgba(0,0,0,0.9)]" aria-hidden />
      </div>

      <div className="flex gap-1.5 p-2">
        <button type="button" className="btn btn-ghost min-h-10 flex-1 whitespace-nowrap px-1 text-xs" disabled={!cur} onClick={split} aria-label="Clip an der Linie teilen">
          ✂ Teilen
        </button>
        <button type="button" className="btn btn-ghost min-h-10 flex-1 whitespace-nowrap px-1 text-xs" disabled={!cur} onClick={startHere} aria-label="Anfang hier">
          ⇤ Anfang
        </button>
        <button type="button" className="btn btn-ghost min-h-10 flex-1 whitespace-nowrap px-1 text-xs" disabled={!cur} onClick={endHere} aria-label="Ende hier">
          Ende ⇥
        </button>
        <button type="button" className="btn btn-ghost min-h-10 flex-1 whitespace-nowrap px-1 text-xs" disabled={!cur} onClick={duplicate} aria-label="Clip doppeln">
          Doppeln
        </button>
        <button type="button" className="btn btn-ghost min-h-10 w-10 shrink-0 px-0 text-sm" disabled={!cur} onClick={remove} aria-label="Clip löschen">
          🗑
        </button>
        <button type="button" className={`btn min-h-10 w-10 shrink-0 px-0 text-sm ${exact ? "btn-primary" : "btn-ghost"}`} disabled={!cur} onClick={() => setExact((v) => !v)} aria-label="Sekunden genau einstellen">
          ⋯
        </button>
      </div>
      {hint && <p className="px-3 pb-2 text-xs text-amber-200">{hint}</p>}
      {exact && cur && (
        <div className="flex items-center gap-2 border-t border-line px-3 py-2 text-sm">
          <label className="flex flex-1 items-center gap-2 text-muted">
            Von
            <input
              type="number"
              inputMode="decimal"
              className="input"
              min={0}
              step={0.1}
              value={cur.start}
              aria-label="Anfang in Sekunden"
              onChange={(e) => {
                const v = num(e.target.value);
                if (v === null || Number.isFinite(v)) setTrim(v ?? 0, cur.end);
              }}
            />
          </label>
          <label className="flex flex-1 items-center gap-2 text-muted">
            bis
            <input
              type="number"
              inputMode="decimal"
              className="input"
              min={0}
              step={0.1}
              value={cur.end ?? ""}
              placeholder={cur.duration ? `${Math.round(cur.duration * 10) / 10}` : "Ende"}
              aria-label="Ende in Sekunden"
              onChange={(e) => {
                const v = num(e.target.value);
                if (v === null || Number.isFinite(v)) setTrim(cur.start, v);
              }}
            />
          </label>
          <button type="button" className="shrink-0 text-accent underline disabled:opacity-40" disabled={cur.start === 0 && cur.end === null} onClick={() => setTrim(0, null)}>
            Ganz
          </button>
        </div>
      )}
    </div>
  );
}
