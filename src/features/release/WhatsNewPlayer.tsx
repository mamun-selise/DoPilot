import { Download, Maximize2, Pause, Play, RotateCcw, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n/LocalizationProvider";
import { Alert } from "../../shared/ui/Alert";
import { drawFrame, HEIGHT, totalDuration, WIDTH, type Scene } from "./whatsNewVideo";

// Containers MediaRecorder may write, best first: MP4 where the browser can, WebM everywhere else.
const FORMATS = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];

// Plays the scenes on a canvas. Download records a real-time playback of that canvas into a video file, so it takes
// as long as the video and the tab has to stay visible (hidden tabs stop drawing).
export function WhatsNewPlayer({ fileName, scenes }: { fileName: string; scenes: Scene[] }) {
  const { t } = useT();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const positionRef = useRef(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = totalDuration(scenes);
  const format = typeof MediaRecorder === "undefined" ? undefined : FORMATS.find((type) => MediaRecorder.isTypeSupported(type));

  const draw = (at: number) => {
    const ctx = canvasRef.current?.getContext("2d");
    if (ctx) drawFrame(ctx, scenes, at);
  };
  const seek = (at: number) => {
    positionRef.current = Math.min(total, Math.max(0, at));
    setPosition(positionRef.current);
    draw(positionRef.current);
  };

  // New scenes (another comparison, items ticked on or off) start from the beginning and play.
  useEffect(() => {
    recorderRef.current?.stop();
    seek(0);
    setPlaying(true);
  }, [scenes]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      positionRef.current = Math.min(total, positionRef.current + (now - last));
      last = now;
      draw(positionRef.current);
      setPosition(positionRef.current);
      if (positionRef.current >= total) {
        setPlaying(false);
        recorderRef.current?.stop();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, scenes]);

  useEffect(() => () => recorderRef.current?.stop(), []);

  function toggle() {
    if (!playing && positionRef.current >= total) seek(0);
    setPlaying(!playing);
  }

  function record() {
    const canvas = canvasRef.current;
    if (!canvas || !format) return;
    setError(null);
    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: format, videoBitsPerSecond: 6_000_000 });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return;
    }
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      recorderRef.current = null;
      setRecording(false);
      // Stopped before the end (cancelled, or the video changed): nothing to save.
      if (positionRef.current < total || !chunks.length) return;
      const url = URL.createObjectURL(new Blob(chunks, { type: format.split(";")[0] }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${fileName}.${format.startsWith("video/mp4") ? "mp4" : "webm"}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    };
    recorderRef.current = recorder;
    seek(0);
    recorder.start(250);
    setRecording(true);
    setPlaying(true);
  }

  function stopRecording() {
    setPlaying(false);
    recorderRef.current?.stop();
  }

  return (
    <div className="panel whats-new-player">
      <canvas ref={canvasRef} width={WIDTH} height={HEIGHT} className="whats-new-canvas" onClick={recording ? undefined : toggle} />
      <div className="whats-new-controls">
        <button className="icon-button" onClick={toggle} disabled={recording} title={playing ? t("whatsNew.pause") : t("whatsNew.play")}>
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <button className="icon-button" onClick={() => seek(0)} disabled={recording} title={t("whatsNew.restart")}>
          <RotateCcw size={18} />
        </button>
        <input
          type="range"
          className="whats-new-scrub"
          min={0}
          max={total}
          step={50}
          value={position}
          disabled={recording}
          onChange={(event) => seek(Number(event.target.value))}
          aria-label={t("whatsNew.position")}
        />
        <span className="muted mono-sm">{clock(position)} / {clock(total)}</span>
        <button className="icon-button" onClick={() => canvasRef.current?.requestFullscreen?.()} title={t("whatsNew.fullscreen")}>
          <Maximize2 size={18} />
        </button>
        {recording ? (
          <button className="primary-button danger" onClick={stopRecording}>
            <Square size={16} /> {fill(t("whatsNew.recording"), { percent: Math.round((100 * position) / total) })}
          </button>
        ) : (
          <button className="primary-button" onClick={record} disabled={!format}>
            <Download size={16} /> {t("whatsNew.download")}
          </button>
        )}
      </div>
      {!format ? <Alert tone="warn">{t("whatsNew.recordUnsupported")}</Alert> : null}
      {recording ? <p className="muted">{t("whatsNew.recordingHint")}</p> : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
    </div>
  );
}

function clock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function fill(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}
