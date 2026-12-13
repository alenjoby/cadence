import { cancelExport, finishExport, sendExportFrame, startExport } from "../api";
import type { FinishExportResponse, ProjectState } from "../types";
import type { MediaPool } from "./mediaPool";
import { WebGLCompositor } from "./webglCompositor";

export interface ExportOptions {
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  crf: number;
}

export interface ExportProgress {
  frame: number;
  totalFrames: number;
  percent: number;
  elapsedSec: number;
}

/**
 * Runs a 1:1 pixel-identical MP4 export by stepping through every frame on a dedicated
 * offscreen WebGL2Compositor and piping raw RGBA frames straight to Rust's FFmpeg process.
 */
export async function runUnifiedExport(
  state: ProjectState,
  mediaPool: MediaPool,
  opts: ExportOptions,
  signal: AbortSignal,
  onProgress: (p: ExportProgress) => void,
): Promise<FinishExportResponse> {
  const started = await startExport({
    output_path: opts.outputPath,
    width: opts.width,
    height: opts.height,
    fps: opts.fps,
    crf: opts.crf,
  });

  const offscreen = document.createElement("canvas");
  offscreen.width = started.width;
  offscreen.height = started.height;
  const compositor = new WebGLCompositor(offscreen);
  compositor.resize(started.width, started.height);

  const frameByteSize = started.width * started.height * 4;
  // Batch up to ~32MB of RGBA frames per HTTP POST to cut roundtrip overhead 4x-8x
  const batchFrames = Math.max(1, Math.min(12, Math.floor((32 * 1024 * 1024) / frameByteSize)));
  const batchBuffer = new Uint8Array(batchFrames * frameByteSize);
  let buffered = 0;

  const t0 = performance.now();
  try {
    await compositor.preloadLutsForState(state);

    for (let frame = 0; frame < started.total_frames; frame++) {
      if (signal.aborted) {
        await cancelExport(started.job_id);
        throw new Error("Export cancelled");
      }

      const timeSec = Math.min(started.duration_sec, frame / started.fps);
      await mediaPool.seekExactForExport(state, timeSec);
      compositor.renderFrame(state, timeSec, mediaPool, { forExport: true });
      const rgba = compositor.readRgbaFrame();
      batchBuffer.set(rgba, buffered * frameByteSize);
      buffered++;

      if (buffered === batchFrames || frame === started.total_frames - 1) {
        const chunk =
          buffered === batchFrames
            ? batchBuffer
            : batchBuffer.subarray(0, buffered * frameByteSize);
        await sendExportFrame(started.job_id, chunk);
        buffered = 0;
        // Brief yield per batch keeps UI & Cancel button responsive
        await new Promise((r) => setTimeout(r, 0));
      }

      onProgress({
        frame: frame + 1,
        totalFrames: started.total_frames,
        percent: Math.min(99, Math.round(((frame + 1) / started.total_frames) * 100)),
        elapsedSec: (performance.now() - t0) / 1000,
      });
    }

    const done = await finishExport(started.job_id);
    onProgress({
      frame: started.total_frames,
      totalFrames: started.total_frames,
      percent: 100,
      elapsedSec: (performance.now() - t0) / 1000,
    });
    return done;
  } catch (err) {
    if (!signal.aborted) {
      await cancelExport(started.job_id);
    }
    throw err;
  } finally {
    compositor.dispose();
    mediaPool.disposeExportDecoders();
  }
}
