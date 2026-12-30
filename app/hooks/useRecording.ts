import { useEffect, useState } from "react";
import type { eventWithTime } from "@rrweb/types";
import type { RecordingManifest } from "../types/recordings.js";
import { fetchManifest, fetchSegment } from "../pages/recordings/recordings-api.js";

/** One recorded visit: its page loads, and the events of the one being watched. */
export function useRecording(sessionId: string, day: string, key: string) {
  const [manifest, setManifest] = useState<RecordingManifest | null>(null);
  const [index, setIndex] = useState(0);
  const [events, setEvents] = useState<eventWithTime[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetchManifest(sessionId, day, key).then(
      (loaded) => live && setManifest(loaded),
      () => live && setError("Could not load this recording."),
    );
    return () => {
      live = false;
    };
  }, [sessionId, day, key]);

  useEffect(() => {
    if (!manifest?.segments[index]) return;
    let live = true;
    setEvents(null);
    void fetchSegment(manifest, index, key).then((loaded) => {
      if (!live) return;
      const playable = loaded.length >= 2;
      setError(playable ? "" : "This page load has too little stored to play.");
      if (playable) setEvents(loaded);
    });
    return () => {
      live = false;
    };
  }, [manifest, index, key]);

  return { manifest, index, setIndex, events, error, setError };
}
