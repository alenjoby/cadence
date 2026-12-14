import { mediaUrl } from "../api";
import type { Clip, MediaAsset, ProjectState } from "../types";
import { getActiveTransitionIncomingIds } from "./transitions";

interface ManagedMedia {
  clipId: string;
  assetId: string;
  variant: "proxy" | "source";
  element: HTMLVideoElement | HTMLAudioElement;
  isVideo: boolean;
  seeking: boolean;
  pendingTime: number | null;
}

export function computeClipMediaTime(clip: Clip, asset: MediaAsset, timelineSec: number): number {
  if (clip.kind.type !== "media") return 0;
  const local = Math.max(0, Math.min(clip.duration_sec, timelineSec - clip.start_sec));
  const speed = Math.max(0.1, Math.min(10.0, clip.kind.speed || 1));
  const rawOffset = local * speed;
  const maxSrc = Math.max(0.05, asset.duration_sec - 0.02);
  if (clip.kind.reversed) {
    const endPos = Math.min(maxSrc, clip.kind.source_start_sec + clip.duration_sec * speed);
    return Math.max(0, Math.min(maxSrc, endPos - rawOffset));
  }
  return Math.max(0, Math.min(maxSrc, clip.kind.source_start_sec + rawOffset));
}

export function computeClipVolume(clip: Clip, timelineSec: number): number {
  if (clip.kind.type !== "media") return 0;
  const base = Math.max(0, Math.min(1, clip.kind.volume ?? 1));
  const local = timelineSec - clip.start_sec;
  if (local < 0 || local > clip.duration_sec) return 0;

  let env = 1;
  const fi = Math.min(clip.kind.fade_in_sec || 0, clip.duration_sec * 0.5);
  const fo = Math.min(clip.kind.fade_out_sec || 0, clip.duration_sec * 0.5);
  if (fi > 0.01 && local < fi) {
    env = Math.min(env, local / fi);
  }
  if (fo > 0.01 && clip.duration_sec - local < fo) {
    env = Math.min(env, Math.max(0, clip.duration_sec - local) / fo);
  }
  return Math.max(0, Math.min(1, base * env));
}

/**
 * Manages CORS-clean HTML5 video/audio/image decoders with:
 * - Proxy-first all-keyframe decoding for instant zero-lag scrubbing
 * - Latest-seek-wins coalescing (never piles up decoder seeks during fast drags)
 * - Real synchronized multi-track audio playback with fade ramps
 * - Separate full-resolution source decoders for deterministic 1:1 export
 */
export class MediaPool {
  private previewMedia = new Map<string, ManagedMedia>();
  private exportMedia = new Map<string, HTMLVideoElement>();
  private images = new Map<string, HTMLImageElement>();
  private onFrameReady: () => void;
  private useProxy = false;

  constructor(onFrameReady: () => void) {
    this.onFrameReady = onFrameReady;
  }

  public setUseProxy(enabled: boolean) {
    this.useProxy = enabled;
  }

  private getOrCreateImage(asset: MediaAsset): HTMLImageElement {
    let img = this.images.get(asset.id);
    if (!img) {
      img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => this.onFrameReady();
      img.src = mediaUrl(asset.id, "source");
      this.images.set(asset.id, img);
    }
    return img;
  }

  private getOrCreatePreviewMedia(clip: Clip, asset: MediaAsset): ManagedMedia {
    const codec = (asset.video_codec || "").toLowerCase();
    const isWebNative =
      !codec ||
      codec.includes("h264") ||
      codec.includes("avc") ||
      codec.includes("vp8") ||
      codec.includes("vp9") ||
      codec.includes("av1");
    const desiredVariant: "proxy" | "source" =
      asset.kind === "video" && asset.proxy_ready && (this.useProxy || !isWebNative)
        ? "proxy"
        : "source";
    const existing = this.previewMedia.get(clip.id);

    if (existing && existing.assetId === asset.id) {
      if (existing.isVideo && existing.variant !== desiredVariant) {
        const prevTime = existing.element.currentTime || 0;
        const wasPlaying = !existing.element.paused;
        const prevMuted = existing.element.muted;
        const prevVol = existing.element.volume;
        const prevRate = existing.element.playbackRate;
        existing.variant = desiredVariant;
        existing.seeking = false;
        existing.pendingTime = prevTime;
        existing.element.src = mediaUrl(asset.id, desiredVariant);
        existing.element.load();
        existing.element.muted = prevMuted;
        existing.element.volume = prevVol;
        try {
          existing.element.playbackRate = prevRate;
        } catch {
          // Ignore rate clamp failure
        }
        if (wasPlaying) {
          existing.element.play().catch(() => {});
        }
      }
      return existing;
    }

    if (existing) {
      existing.element.pause();
      existing.element.removeAttribute("src");
      existing.element.load();
    }

    const isVideo = asset.kind === "video";
    const el = isVideo ? document.createElement("video") : document.createElement("audio");
    el.crossOrigin = "anonymous";
    el.preload = "auto";
    if (isVideo) {
      const v = el as HTMLVideoElement;
      v.playsInline = true;
      v.muted = true;
    }

    const managed: ManagedMedia = {
      clipId: clip.id,
      assetId: asset.id,
      variant: desiredVariant,
      element: el,
      isVideo,
      seeking: false,
      pendingTime: null,
    };

    const flushPendingSeek = () => {
      managed.seeking = false;
      this.onFrameReady();
      if (managed.pendingTime !== null) {
        const next = managed.pendingTime;
        managed.pendingTime = null;
        if (Math.abs((el.currentTime || 0) - next) > 0.015) {
          this.issueCoalescedSeek(managed, next);
        }
      }
    };

    el.addEventListener("seeked", flushPendingSeek);
    el.addEventListener("loadeddata", () => {
      if (managed.pendingTime !== null) {
        const next = managed.pendingTime;
        managed.pendingTime = null;
        this.issueCoalescedSeek(managed, next);
      } else {
        this.onFrameReady();
      }
    });

    el.src = mediaUrl(asset.id, desiredVariant);
    el.load();
    this.previewMedia.set(clip.id, managed);
    return managed;
  }

  private issueCoalescedSeek(managed: ManagedMedia, targetSec: number) {
    const el = managed.element;
    if (el.readyState < 1) {
      managed.pendingTime = targetSec;
      return;
    }
    if (managed.seeking) {
      managed.pendingTime = targetSec;
      return;
    }
    if (Math.abs((el.currentTime || 0) - targetSec) <= 0.015) {
      return;
    }
    managed.seeking = true;
    managed.pendingTime = null;
    try {
      el.currentTime = targetSec;
    } catch {
      managed.seeking = false;
    }
  }

  /**
   * Synchronizes all preview media decoders to the live playhead (scrub or real-time play).
   */
  public syncForPreview(state: ProjectState, playheadSec: number, isPlaying: boolean) {
    const assetById = new Map(state.assets.map((a) => [a.id, a]));
    const trackById = new Map(state.tracks.map((t) => [t.id, t]));
    const incomingTransitionIds = getActiveTransitionIncomingIds(state, playheadSec);
    const liveClipIds = new Set<string>();

    for (const clip of state.clips) {
      if (clip.kind.type !== "media") continue;
      const asset = assetById.get(clip.kind.asset_id);
      if (!asset) continue;

      if (asset.kind === "image") {
        this.getOrCreateImage(asset);
        continue;
      }

      liveClipIds.add(clip.id);
      const managed = this.getOrCreatePreviewMedia(clip, asset);
      const el = managed.element;
      const track = trackById.get(clip.track_id);
      const active =
        (playheadSec >= clip.start_sec && playheadSec <= clip.start_sec + clip.duration_sec) ||
        incomingTransitionIds.has(clip.id);

      if (!active) {
        if (!el.paused) el.pause();
        el.muted = true;
        continue;
      }

      const sampleSec = Math.max(playheadSec, clip.start_sec);
      const targetSec = computeClipMediaTime(clip, asset, sampleSec);
      const rate = Math.max(0.25, Math.min(4.0, clip.kind.speed || 1));

      if (isPlaying && !clip.kind.reversed) {
        const vol = track?.muted ? 0 : computeClipVolume(clip, playheadSec);
        el.muted = !asset.has_audio || vol <= 0.004;
        el.volume = vol;
        const drift = Math.abs((el.currentTime || 0) - targetSec);
        if (drift > 0.25 && !managed.seeking) {
          this.issueCoalescedSeek(managed, targetSec);
        } else if (drift > 0.05 && drift <= 0.25) {
          // Gentle playbackRate micro-nudge to erase 50-250ms drift without visible frame hitch
          const sign = targetSec > (el.currentTime || 0) ? 1.03 : 0.97;
          const nudged = Math.max(0.25, Math.min(4.0, rate * sign));
          try {
            if (Math.abs(el.playbackRate - nudged) > 0.005) el.playbackRate = nudged;
          } catch {}
        } else if (Math.abs(el.playbackRate - rate) > 0.01) {
          try {
            el.playbackRate = rate;
          } catch {
            // Browser rejected extreme playbackRate
          }
        }
        if (el.paused && el.readyState >= 2) {
          el.play().catch(() => {});
        }
      } else {
        if (!el.paused) el.pause();
        el.muted = true;
        this.issueCoalescedSeek(managed, targetSec);
      }
    }

    // Lookahead pre-roll (next 1.5s): keep upcoming clip decoders pre-positioned at frame 0
    if (isPlaying) {
      for (const clip of state.clips) {
        if (clip.kind.type !== "media") continue;
        const asset = assetById.get(clip.kind.asset_id);
        if (!asset || asset.kind === "image") continue;
        if (clip.start_sec > playheadSec && clip.start_sec <= playheadSec + 1.5) {
          const managed = this.getOrCreatePreviewMedia(clip, asset);
          if (!managed.element.paused) managed.element.pause();
          managed.element.muted = true;
          const startTarget = computeClipMediaTime(clip, asset, clip.start_sec);
          if (Math.abs((managed.element.currentTime || 0) - startTarget) > 0.05 && !managed.seeking) {
            this.issueCoalescedSeek(managed, startTarget);
          }
        }
      }
    }

    // Prune deleted clips and evicted image elements
    for (const [clipId, managed] of this.previewMedia.entries()) {
      if (!liveClipIds.has(clipId)) {
        managed.element.pause();
        managed.element.removeAttribute("src");
        managed.element.load();
        this.previewMedia.delete(clipId);
      }
    }
    for (const [assetId, img] of this.images.entries()) {
      if (!assetById.has(assetId)) {
        img.removeAttribute("src");
        this.images.delete(assetId);
      }
    }
  }

  /**
   * Media-Master Clock: returns the exact timeline timestamp derived from the active
   * playing video/audio element so timeline needle and preview frames stay locked <16ms.
   */
  public getMasterPlaybackTime(state: ProjectState, fallbackSec: number): number | null {
    const assetById = new Map(state.assets.map((a) => [a.id, a]));
    const trackById = new Map(state.tracks.map((t) => [t.id, t]));
    let fallbackAudioTime: number | null = null;

    for (const clip of state.clips) {
      if (clip.kind.type !== "media" || clip.kind.reversed) continue;
      if (fallbackSec < clip.start_sec || fallbackSec >= clip.start_sec + clip.duration_sec) {
        continue;
      }
      const managed = this.previewMedia.get(clip.id);
      if (!managed) continue;
      const el = managed.element;
      if (el.paused || el.readyState < 2 || managed.seeking) continue;

      const asset = assetById.get(clip.kind.asset_id);
      if (!asset) continue;
      const spd = Math.max(0.1, Math.min(10.0, clip.kind.speed || 1));
      const derived = clip.start_sec + ((el.currentTime || 0) - clip.kind.source_start_sec) / spd;
      if (!Number.isFinite(derived) || Math.abs(derived - fallbackSec) > 0.35) continue;

      const tr = trackById.get(clip.track_id);
      if (tr && tr.kind === "video" && tr.visible) {
        return Math.max(clip.start_sec, Math.min(clip.start_sec + clip.duration_sec, derived));
      }
      if (fallbackAudioTime === null) {
        fallbackAudioTime = Math.max(
          clip.start_sec,
          Math.min(clip.start_sec + clip.duration_sec, derived),
        );
      }
    }
    return fallbackAudioTime;
  }

  public pauseAll() {
    for (const managed of this.previewMedia.values()) {
      if (!managed.element.paused) managed.element.pause();
      managed.element.muted = true;
    }
  }

  public getVisualSource(
    clip: Clip,
    asset: MediaAsset,
    forExport: boolean,
  ): HTMLVideoElement | HTMLImageElement | null {
    if (asset.kind === "image") {
      const img = this.getOrCreateImage(asset);
      return img.complete && img.naturalWidth > 0 ? img : null;
    }
    if (asset.kind === "video") {
      if (forExport) {
        const v = this.exportMedia.get(clip.id);
        return v && v.readyState >= 2 && v.videoWidth > 0 ? v : null;
      }
      const managed = this.previewMedia.get(clip.id);
      if (!managed || !managed.isVideo) return null;
      const v = managed.element as HTMLVideoElement;
      return v.readyState >= 2 && v.videoWidth > 0 ? v : null;
    }
    return null;
  }

  /**
   * Deterministically seeks full-resolution `?variant=source` video decoders for 1:1 export.
   */
  public async seekExactForExport(state: ProjectState, timeSec: number): Promise<void> {
    const assetById = new Map(state.assets.map((a) => [a.id, a]));
    const trackById = new Map(state.tracks.map((t) => [t.id, t]));
    const incomingTransitionIds = getActiveTransitionIncomingIds(state, timeSec);
    const tasks: Promise<void>[] = [];

    for (const clip of state.clips) {
      if (clip.kind.type !== "media") continue;
      const inWindow = timeSec >= clip.start_sec && timeSec <= clip.start_sec + clip.duration_sec;
      if (!inWindow && !incomingTransitionIds.has(clip.id)) continue;
      const track = trackById.get(clip.track_id);
      if (track && (!track.visible || track.kind === "audio")) continue;
      const asset = assetById.get(clip.kind.asset_id);
      if (!asset || asset.kind === "audio") continue;

      if (asset.kind === "image") {
        const img = this.getOrCreateImage(asset);
        if (!img.complete) {
          tasks.push(
            new Promise<void>((resolve) => {
              const done = () => resolve();
              img.addEventListener("load", done, { once: true });
              img.addEventListener("error", done, { once: true });
              setTimeout(done, 4000);
            }),
          );
        }
        continue;
      }

      let video = this.exportMedia.get(clip.id);
      if (!video) {
        video = document.createElement("video");
        video.crossOrigin = "anonymous";
        video.preload = "auto";
        video.muted = true;
        video.playsInline = true;
        video.src = mediaUrl(asset.id, "source");
        video.load();
        this.exportMedia.set(clip.id, video);
      }

      const targetSec = computeClipMediaTime(clip, asset, Math.max(timeSec, clip.start_sec));
      const vid = video;
      tasks.push(
        new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(finish, 3500);

          const performSeek = () => {
            if (Math.abs((vid.currentTime || 0) - targetSec) <= 0.008 && vid.readyState >= 2) {
              finish();
              return;
            }
            const onSeeked = () => finish();
            vid.addEventListener("seeked", onSeeked, { once: true });
            try {
              vid.currentTime = targetSec;
            } catch {
              finish();
            }
          };

          if (vid.readyState >= 2) {
            performSeek();
          } else {
            vid.addEventListener("loadeddata", performSeek, { once: true });
            vid.addEventListener("error", finish, { once: true });
          }
        }),
      );
    }

    await Promise.all(tasks);
  }

  public disposeExportDecoders() {
    for (const v of this.exportMedia.values()) {
      v.pause();
      v.removeAttribute("src");
      v.load();
    }
    this.exportMedia.clear();
  }

  public dispose() {
    this.pauseAll();
    for (const m of this.previewMedia.values()) {
      m.element.removeAttribute("src");
      m.element.load();
    }
    this.previewMedia.clear();
    this.disposeExportDecoders();
    this.images.clear();
  }
}
