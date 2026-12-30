import { useCallback, useEffect, useRef, useState } from "react";
import type { eventWithTime } from "@rrweb/types";
import type { Size } from "../types/recordings.js";
import { viewportsOf } from "../utils/recordings.js";

/** The part of rrweb's Replayer the player uses (the module is loaded lazily). */
type ReplayerLike = {
  play(offset?: number): void;
  pause(offset?: number): void;
  setConfig(config: { speed?: number; skipInactive?: boolean }): void;
  getCurrentTime(): number;
  getMetaData(): { totalTime: number };
  on(event: string, handler: (payload?: unknown) => void): unknown;
  destroy(): void;
  wrapper: HTMLDivElement;
};

type Options = { events: eventWithTime[] | null; speed: number; skipIdle: boolean; onFinish: () => boolean; onError: () => void };

/** Room kept on screen for the header, timeline and controls around the picture. */
const CONTROLS_HEIGHT = 330;
const MIN_STAGE_HEIGHT = 240;

/** Plays `events` inside `root`, scaled to fit `stage`. `onFinish` returns true when more follows. */
export function useReplayer({ events, speed, skipIdle, onFinish, onError }: Options) {
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [total, setTotal] = useState(0);
  const [height, setHeight] = useState(420);
  const stage = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const replayer = useRef<ReplayerLike | null>(null);
  const viewport = useRef<Size>({ width: 1280, height: 800 });
  const tallest = useRef(new Map<number, number>());
  /** Whether the next page load starts playing by itself. */
  const resume = useRef(false);
  const latest = useRef({ speed, skipIdle, onFinish, onError });
  latest.current = { speed, skipIdle, onFinish, onError };

  const fit = useCallback(() => {
    if (!stage.current || !root.current || !replayer.current) return;
    const { width, height: visible } = viewport.current;
    const frame = Math.max(visible, tallest.current.get(width) ?? 0);
    const room = Math.max(MIN_STAGE_HEIGHT, window.innerHeight - CONTROLS_HEIGHT);
    const scale = Math.min(1, stage.current.clientWidth / width, room / frame);
    Object.assign(replayer.current.wrapper.style, { transform: `scale(${scale})`, transformOrigin: "top left" });
    // The transform leaves the layout box as it was, so the root takes the scaled size.
    Object.assign(root.current.style, { width: `${width * scale}px`, height: `${visible * scale}px` });
    setHeight(frame * scale);
  }, []);

  useEffect(() => {
    const element = root.current;
    if (!events || !element) return;
    let cancelled = false;
    void Promise.all([import("@rrweb/replay"), import("@rrweb/replay/dist/style.css")]).then(
      ([{ Replayer }]) => {
        if (cancelled) return;
        element.innerHTML = "";
        const player = new Replayer(events, {
          root: element,
          speed: latest.current.speed,
          skipInactive: latest.current.skipIdle,
          showWarning: false,
          UNSAFE_replayCanvas: false,
        }) as unknown as ReplayerLike;
        replayer.current = player;
        const sizes = viewportsOf(events);
        viewport.current = sizes.first;
        tallest.current = sizes.tallest;
        setTotal(player.getMetaData().totalTime);
        setCurrent(0);
        player.on("resize", (size) => {
          viewport.current = size as Size;
          fit();
        });
        player.on("finish", () => {
          setPlaying(false);
          resume.current = latest.current.onFinish();
        });
        fit();
        if (resume.current) player.play(0);
        else player.pause(0);
        setPlaying(resume.current);
        resume.current = false;
      },
      () => {
        if (!cancelled) latest.current.onError();
      },
    );
    return () => {
      cancelled = true;
      replayer.current?.destroy();
      replayer.current = null;
    };
  }, [events, fit]);

  useEffect(() => {
    replayer.current?.setConfig({ speed, skipInactive: skipIdle });
  }, [speed, skipIdle]);

  useEffect(() => {
    if (!playing) return;
    let frame = requestAnimationFrame(function tick() {
      if (replayer.current) setCurrent(replayer.current.getCurrentTime());
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  useEffect(() => {
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [fit]);

  const seek = (ms: number) => {
    const at = Math.max(0, Math.min(ms, total));
    if (playing) replayer.current?.play(at);
    else replayer.current?.pause(at);
    setCurrent(at);
  };

  const toggle = () => {
    if (!replayer.current) return;
    if (playing) replayer.current.pause();
    else replayer.current.play(current >= total ? 0 : current);
    setPlaying(!playing);
  };

  /** Call before switching to another page load, so it goes on playing if this one was. */
  const keepPlaying = () => {
    resume.current = playing;
    setPlaying(false);
  };

  return { stage, root, height, playing, current, total, seek, toggle, keepPlaying };
}
