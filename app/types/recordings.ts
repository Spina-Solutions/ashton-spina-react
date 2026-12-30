/** What /api/recordings returns (server/replay/recordings-route.ts), as far as the page reads it. */
export type SignalCounts = { rage: number; dead: number; errors: number };

export type RecordingRow = {
  sessionId: string;
  startedAt: string;
  durationSeconds: number;
  templates: string[];
  markers: SignalCounts;
};

export type RecordingList = { sessions: RecordingRow[]; total: number };

export type RecordingSegment = {
  segmentId: string;
  startedAt: string;
  chunks: { seq: number; file: string; template: string }[];
  markers: SignalCounts;
};

export type RecordingManifest = { sessionId: string; day: string; segments: RecordingSegment[] };

export type MarkerKind = "rage_click" | "dead_click" | "error_click" | "error" | "page";
export type Marker = { offset: number; kind: MarkerKind; label: string };
export type Size = { width: number; height: number };
