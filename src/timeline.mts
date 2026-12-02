import type { SessionEvent } from "./contracts";

export interface ReplayEntry {
  body: string;
  imageId?: string;
}

export interface ReplayMarker {
  event: SessionEvent;
  offset: number;
  entry: ReplayEntry | null;
  phase: SessionEvent["phase"];
}

export function buildTimeline(events: SessionEvent[]) {
  // The event API pages by sequence. A clock rollback can place a later edit's UTC before Finish.
  const end = events.findIndex(event => event.kind === "session.finished");
  if (end < 0) throw new Error("This session has no finish marker.");
  const original = events.slice(0, end + 1);
  let ceiling = Infinity;
  const ceilings = new Array<number>(original.length);
  for (let i = end; i >= 0; i--) {
    ceiling = original[i].elapsedMs ?? ceiling;
    ceilings[i] = ceiling;
  }

  let anchorTime = Date.parse(original[0].occurredAt);
  let anchorOffset = 0;
  let offset = 0;
  let entry: ReplayEntry | null = null;
  let phase: SessionEvent["phase"] = null;
  const images = new Map<string, string>();
  const markers: ReplayMarker[] = [];
  for (const [i, event] of original.entries()) {
    const utc = Date.parse(event.occurredAt);
    if (event.elapsedMs !== null) {
      anchorTime = utc;
      anchorOffset = event.elapsedMs;
      offset = Math.max(offset, anchorOffset);
    } else if (Number.isFinite(utc - anchorTime)) {
      // Presentation estimate only. Keep a missing offset between its recorded neighbors.
      offset = Math.max(offset, Math.min(ceilings[i], anchorOffset + utc - anchorTime));
    }
    if (event.kind === "note.added" || event.kind === "note.edited") {
      const { noteId, body, imageId } = event.payload;
      if (imageId) images.set(noteId, imageId);
      entry = { body, imageId: images.get(noteId) };
    }
    phase = event.kind === "session.finished" ? "finished" : event.phase ?? phase;
    markers.push({ event, offset, entry, phase });
  }
  return { markers, later: events.slice(end + 1) };
}

export class Playback {
  index = 0;
  position = 0;
  rate: 1 | 5 | 20 = 1;
  playing = false;
  private startedAt = 0;
  private startedFrom = 0;

  constructor(readonly markers: ReplayMarker[]) {}

  get duration(): number { return this.markers[this.markers.length - 1].offset; }

  select(index: number): void {
    this.playing = false;
    this.index = index;
    this.position = this.markers[index].offset;
  }

  private locate(offset: number): void {
    this.position = Math.max(0, Math.min(offset, this.duration));
    // An elapsed seek includes every marker at that instant. Selecting a marker is exact.
    let low = 0, high = this.markers.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (this.markers[mid].offset <= this.position) low = mid + 1;
      else high = mid;
    }
    this.index = Math.max(0, low - 1);
  }

  seek(offset: number): void {
    this.playing = false;
    this.locate(offset);
  }

  play(now: number): void {
    if (this.index === this.markers.length - 1) this.select(0);
    this.startedAt = now;
    this.startedFrom = this.position;
    this.playing = true;
  }

  tick(now: number): void {
    if (!this.playing) return;
    this.locate(this.startedFrom + Math.max(0, now - this.startedAt) * this.rate);
    if (this.position === this.duration) this.playing = false;
  }

  pause(now: number): void {
    this.tick(now);
    this.playing = false;
  }

  setRate(rate: 1 | 5 | 20, now: number): void {
    this.tick(now);
    this.startedAt = now;
    this.startedFrom = this.position;
    this.rate = rate;
  }

  restart(now: number): void {
    const resume = this.playing;
    this.select(0);
    if (resume) this.play(now);
  }
}
