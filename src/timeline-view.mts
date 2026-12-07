import type { Reply, SessionEvent, SessionEventPage } from "./contracts";
import { amendmentTime, element } from "./dom.mjs";
import { buildTimeline, Playback } from "./timeline.mjs";

const labels = {
  "session.started": "Start", "session.paused": "Pause", "session.resumed": "Resume",
  "break.started": "Break", "break.ended": "Break ended", "session.finished": "Finish",
  "note.added": "Note", "note.edited": "Edit",
};

function label(event: SessionEvent): string {
  return event.kind === "note.added" && event.payload.imageId ? "Image" : labels[event.kind];
}

function elapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const millis = String(Math.floor(ms) % 1000).padStart(3, "0");
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") + "." + millis;
}

export function sessionTimeline(openImage: (id: string) => void) {
  const section = element("timeline");
  const status = element("timeline-status");
  const retry = element("timeline-retry");
  const player = element("timeline-player");
  const play = element("timeline-play");
  const speed = element<HTMLSelectElement>("timeline-speed");
  const seek = element<HTMLInputElement>("timeline-seek");
  const strip = element("timeline-markers");
  const later = element<HTMLDetailsElement>("timeline-later");
  const image = element<HTMLButtonElement>("timeline-image");
  const thumb = element<HTMLImageElement>("timeline-thumb");
  const time = element("timeline-time");
  const eventInfo = element("timeline-event");
  const body = element("timeline-entry");
  let selected: string | null = null;
  let request = 0;
  let target: { sessionId: string; eventId: string } | null = null;
  let afterSequence = 0;
  let playback: Playback | null = null;
  const originalNotes = new Map<string, number>();
  let painted = -1;
  let animation = 0;

  function paint(): void {
    if (!playback) return;
    const { index, position, markers, duration, playing } = playback;
    seek.value = String(Math.floor(position));
    const formatted = elapsed(position) + " / " + elapsed(duration);
    time.textContent = formatted;
    seek.setAttribute("aria-valuetext", formatted);
    const action = playing ? "Pause playback" : "Play";
    if (play.textContent !== action) play.textContent = action;
    if (index === painted) return;
    const marker = markers[index];
    const old = strip.children[painted] as HTMLButtonElement | undefined;
    if (old) {
      old.removeAttribute("aria-current");
      old.tabIndex = -1;
    }
    const button = strip.children[index] as HTMLButtonElement;
    button.setAttribute("aria-current", "step");
    button.tabIndex = 0;
    const left = button.offsetLeft;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (left + button.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = left + button.offsetWidth - strip.clientWidth;
    }
    painted = index;
    const { event, phase, entry } = marker;
    eventInfo.textContent = label(event) + " · " + new Date(event.occurredAt).toLocaleString() +
      " · " + (phase === null ? "Phase unknown" : phase[0].toUpperCase() + phase.slice(1));
    body.textContent = entry ? entry.body : "No entry yet.";
    image.hidden = !entry?.imageId;
    if (entry?.imageId) {
      const url = "note-image://saved/" + entry.imageId + "/thumb";
      if (thumb.getAttribute("src") !== url) thumb.src = url;
    } else thumb.removeAttribute("src");
  }

  function tick(now: number): void {
    playback?.tick(now);
    paint();
    if (playback?.playing) animation = requestAnimationFrame(tick);
  }

  play.addEventListener("click", () => {
    if (!playback) return;
    cancelAnimationFrame(animation);
    if (playback.playing) playback.pause(performance.now());
    else {
      playback.play(performance.now());
      animation = requestAnimationFrame(tick);
    }
    paint();
  });
  element("timeline-restart").addEventListener("click", () => { playback?.restart(performance.now()); paint(); });
  speed.addEventListener("change", () => { playback?.setRate(Number(speed.value) as 1 | 5 | 20, performance.now()); paint(); });
  seek.addEventListener("input", () => { playback?.seek(seek.valueAsNumber); paint(); });
  image.addEventListener("click", () => {
    const id = playback?.markers[playback.index].entry?.imageId;
    if (id) openImage(id);
  });

  function renderOriginal(events: SessionEvent[]): void {
    const { markers, later: changes } = buildTimeline(events);
    playback = new Playback(markers);
    playback.rate = Number(speed.value) as 1 | 5 | 20;
    seek.max = String(playback.duration);
    const buttons = document.createDocumentFragment();
    markers.forEach((marker, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "quiet";
      button.tabIndex = -1;
      button.dataset.index = String(index);
      if (marker.event.kind === "note.added") originalNotes.set(marker.event.id, index);
      const title = label(marker.event);
      const approx = marker.event.elapsedMs === null ? "≈" : "";
      button.textContent = title + " · " + approx + elapsed(marker.offset);
      button.setAttribute("aria-label", "Event " + marker.event.sequence + ", " + button.textContent);
      button.addEventListener("click", () => { playback?.select(index); paint(); });
      button.dataset.kind = title;
      buttons.append(button);
    });
    strip.replaceChildren(buttons);
    element("timeline-estimate").hidden = !markers.some(m => m.event.elapsedMs === null);
    appendLater(changes);
    player.hidden = false;
    paint();
  }

  function focusMarker(index: number): void {
    playback?.select(index);
    paint();
    (strip.children[index] as HTMLButtonElement).focus();
  }

  strip.addEventListener("keydown", event => {
    if (!(event.target instanceof HTMLButtonElement) || !playback) return;
    const index = Number(event.target.dataset.index);
    const last = playback.markers.length - 1;
    let target: number;
    switch (event.key) {
      case "ArrowLeft": target = Math.max(0, index - 1); break;
      case "ArrowRight": target = Math.min(last, index + 1); break;
      case "Home": target = 0; break;
      case "End": target = last; break;
      default: return;
    }
    event.preventDefault();
    focusMarker(target);
  });

  function appendLater(changes: SessionEvent[]): void {
    const list = later.querySelector("ol")!;
    for (const event of changes) {
      const item = document.createElement("li");
      item.id = "change-" + event.id;
      item.tabIndex = -1;
      item.append(amendmentTime(event.occurredAt, event.utcOffsetMinutes));
      if (event.kind === "note.edited" || event.kind === "note.added") {
        item.append(event.kind === "note.edited" ? " · Correction" : " · Late note");
        const text = document.createElement("p");
        text.className = "note-text";
        text.textContent = event.payload.body || "(no caption)";
        item.append(text);
        const reason = event.payload.amendment?.reason;
        if (reason) {
          const detail = document.createElement("p");
          detail.className = "note-text";
          detail.textContent = "Reason: " + reason;
          item.append(detail);
        }
        const link = event.payload.amendment;
        const originalId = link?.kind === "correction" ? link.originalEventId : event.payload.noteId;
        const original = event.kind === "note.edited" ? originalNotes.get(originalId) : undefined;
        if (original !== undefined) {
          const originalText = document.createElement("p");
          originalText.className = "note-text";
          originalText.textContent = "Original: " + (playback?.markers[original].entry?.body || "(no caption)");
          item.append(originalText);
          const jump = document.createElement("button");
          jump.type = "button";
          jump.className = "quiet";
          jump.textContent = "Go to original entry";
          jump.addEventListener("click", () => focusMarker(original));
          item.append(jump);
        }
      }
      list.append(item);
    }
    later.hidden = !list.childElementCount;
  }

  async function update(id: string | null, hasFinishedSessions: boolean): Promise<void> {
    const generation = ++request;
    if (target && id !== target.sessionId) target = null;
    section.hidden = !hasFinishedSessions;
    if (id !== selected) {
      element("report-result").textContent = "";
      cancelAnimationFrame(animation);
      selected = id;
      afterSequence = 0;
      originalNotes.clear();
      playback = null;
      painted = -1;
      player.hidden = true;
      strip.replaceChildren();
      later.querySelector("ol")!.replaceChildren();
      later.open = false;
      later.hidden = true;
    }
    retry.hidden = true;
    if (!id) {
      status.textContent = "Choose a finished session in the Session filter to replay it.";
      return;
    }
    if (!playback) status.textContent = "Loading timeline…";
    try {
      const events: SessionEvent[] = [];
      let cursor: number | null = afterSequence;
      do {
        const result: Reply<SessionEventPage> =
          await window.sessionTape.sessionEvents({ sessionId: id, afterSequence: cursor });
        if (generation !== request) return;
        if (!result.ok) throw new Error(result.error);
        events.push(...result.value.events);
        cursor = result.value.nextSequence;
      } while (cursor !== null);
      if (playback) appendLater(events);
      else renderOriginal(events);
      afterSequence = events.at(-1)?.sequence ?? afterSequence;
      status.textContent = "";
      if (target) {
        const item = document.getElementById("change-" + target.eventId);
        if (item) {
          later.open = true;
          item.focus();
        } else {
          const index = playback?.markers.findIndex(marker => marker.event.id === target?.eventId) ?? -1;
          if (index >= 0) focusMarker(index);
        }
        target = null;
      }
    } catch (error) {
      if (generation !== request) return;
      status.textContent = error instanceof Error ? error.message : "Could not load the timeline.";
      retry.hidden = false;
    }
  }
  retry.addEventListener("click", () => { void update(selected, true); });
  return { update, revealOnUpdate(sessionId: string, eventId: string) { target = { sessionId, eventId }; } };
}
