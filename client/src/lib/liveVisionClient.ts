import type { UsageSnapshotMetrics } from "../../../shared/tokenEconomy";

export type LiveVisionSourceKind = "camera" | "screen" | "none";

export type LiveClientEvents = {
  onReady?: () => void;
  onStatus?: (text: string) => void;
  onInputTranscript?: (text: string, finished: boolean) => void;
  onOutputTranscript?: (text: string, finished: boolean) => void;
  onText?: (text: string) => void;
  onTurnComplete?: () => void;
  onInterrupted?: () => void;
  onUsage?: (usage: UsageSnapshotMetrics) => void;
  onError?: (code: string, message: string) => void;
  onClose?: () => void;
  onVideoStreamChange?: (source: LiveVisionSourceKind, stream: MediaStream | null) => void;
};

const MAX_VIDEO_DIMENSION = 768;
const VIDEO_FPS_INTERVAL_MS = 1000;
const DELTA_HASH_GRID = 32;
const DELTA_CHANGE_THRESHOLD = 4.2;

function int16ToBase64(pcm16: Int16Array): string {
  const bytes = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export class LexedLiveVisionClient {
  private ws: WebSocket | null = null;
  private ready = false;
  private pendingOutgoing: string[] = [];
  private events: LiveClientEvents;

  private micStream: MediaStream | null = null;
  private captureCtx: AudioContext | null = null;
  private captureProcessor: ScriptProcessorNode | null = null;

  private playbackCtx: AudioContext | null = null;
  private nextPlaybackTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();

  private videoSource: LiveVisionSourceKind = "none";
  private videoStream: MediaStream | null = null;
  private hiddenVideo: HTMLVideoElement | null = null;
  private offscreenCanvas: HTMLCanvasElement | null = null;
  private diffCanvas: HTMLCanvasElement | null = null;
  private prevLuminance: Uint8Array | null = null;
  private frameInterval: number | null = null;

  constructor(events: LiveClientEvents = {}) {
    this.events = events;
  }

  connect(params: {
    voiceId?: string;
    voiceTone?: string;
    skillId?: string;
    skillSlug?: string;
    crossChatMemory?: string;
  }) {
    this.disconnect();
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const qs = new URLSearchParams();
    if (params.voiceId) qs.set("voiceId", params.voiceId);
    if (params.voiceTone) qs.set("voiceTone", params.voiceTone);
    if (params.skillId) qs.set("skillId", params.skillId);
    if (params.skillSlug) qs.set("skillSlug", params.skillSlug);
    if (params.crossChatMemory) qs.set("crossChatMemory", params.crossChatMemory.slice(0, 1800));

    const ws = new WebSocket(`${proto}//${window.location.host}/api/live/ws?${qs.toString()}`);
    this.ws = ws;
    this.ready = false;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: "setup",
          voiceId: params.voiceId,
          voiceTone: params.voiceTone,
          skillId: params.skillId,
          skillSlug: params.skillSlug,
          crossChatMemory: params.crossChatMemory,
        })
      );
    };

    ws.onmessage = ev => {
      let msg: any;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }

      if (msg.type === "ready") {
        this.ready = true;
        for (const raw of this.pendingOutgoing) {
          if (ws.readyState === WebSocket.OPEN) ws.send(raw);
        }
        this.pendingOutgoing = [];
        this.events.onReady?.();
        return;
      }

      if (msg.type === "status") {
        this.events.onStatus?.(msg.text || "");
      } else if (msg.type === "input_transcript") {
        this.events.onInputTranscript?.(msg.text || "", Boolean(msg.finished));
      } else if (msg.type === "output_transcript") {
        this.events.onOutputTranscript?.(msg.text || "", Boolean(msg.finished));
      } else if (msg.type === "text") {
        this.events.onText?.(msg.text || "");
      } else if (msg.type === "turn_complete") {
        this.events.onTurnComplete?.();
      } else if (msg.type === "interrupted") {
        // Barge-in received: flush buffered playback audio immediately
        this.flushAudioPlayback();
        this.events.onInterrupted?.();
      } else if (msg.type === "audio" && typeof msg.data === "string") {
        this.enqueuePcmAudio(msg.data, msg.mimeType || "audio/pcm;rate=24000");
      } else if (msg.type === "usage" && msg.usage) {
        this.events.onUsage?.(msg.usage);
      } else if (msg.type === "request_high_res_snapshot" && msg.callId) {
        const snapshot = this.captureHighResSnapshot();
        this.sendRaw({
          type: "high_res_snapshot",
          callId: msg.callId,
          mimeType: "image/jpeg",
          data: snapshot?.data ?? "",
          width: snapshot?.width,
          height: snapshot?.height,
        });
      } else if (msg.type === "error") {
        this.events.onError?.(msg.code || "LIVE_ERROR", msg.message || "Live session error.");
      }
    };

    ws.onclose = () => {
      this.ready = false;
      this.events.onClose?.();
    };
  }

  private sendRaw(payload: unknown) {
    const serialized = JSON.stringify(payload);
    if (this.ws && this.ws.readyState === WebSocket.OPEN && (this.ready || (payload as any)?.type === "high_res_snapshot")) {
      this.ws.send(serialized);
    } else if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (this.pendingOutgoing.length > 32) this.pendingOutgoing.shift();
      this.pendingOutgoing.push(serialized);
    }
  }

  sendTextTurn(text: string) {
    const clean = text.trim();
    if (!clean) return;
    this.sendRaw({
      type: "clientContent",
      text: clean,
      turnComplete: true,
    });
  }

  async startMicrophone(): Promise<void> {
    if (this.micStream) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16000,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
    this.micStream = stream;
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx({ sampleRate: 16000 });
    this.captureCtx = ctx;
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    this.captureProcessor = processor;

    processor.onaudioprocess = ev => {
      if (!this.ready) return;
      const input = ev.inputBuffer.getChannelData(0);
      const pcm = new Int16Array(input.length);
      for (let i = 0; i < input.length; i += 1) {
        const clamped = Math.max(-1, Math.min(1, input[i]));
        pcm[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      }
      this.sendRaw({
        type: "realtimeInput",
        audio: {
          mimeType: `audio/pcm;rate=${ctx.sampleRate}`,
          data: int16ToBase64(pcm),
        },
      });
    };

    source.connect(processor);
    processor.connect(ctx.destination);
  }

  stopMicrophone() {
    if (this.captureProcessor) {
      this.captureProcessor.disconnect();
      this.captureProcessor = null;
    }
    if (this.captureCtx) {
      void this.captureCtx.close().catch(() => undefined);
      this.captureCtx = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach(t => t.stop());
      this.micStream = null;
    }
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendRaw({ type: "realtimeInput", audioStreamEnd: true });
    }
  }

  async startVideoFeed(kind: "camera" | "screen"): Promise<MediaStream> {
    this.stopVideoFeed();
    const stream =
      kind === "camera"
        ? await navigator.mediaDevices.getUserMedia({
            video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
          })
        : await navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: { ideal: 5, max: 15 } },
            audio: false,
          });

    this.videoSource = kind;
    this.videoStream = stream;
    this.prevLuminance = null;

    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    this.hiddenVideo = video;

    if (!this.offscreenCanvas) {
      this.offscreenCanvas = document.createElement("canvas");
    }
    if (!this.diffCanvas) {
      this.diffCanvas = document.createElement("canvas");
      this.diffCanvas.width = DELTA_HASH_GRID;
      this.diffCanvas.height = DELTA_HASH_GRID;
    }

    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      this.stopVideoFeed();
    });

    this.frameInterval = window.setInterval(() => {
      this.captureAndEmitFrame();
    }, VIDEO_FPS_INTERVAL_MS);

    this.events.onVideoStreamChange?.(kind, stream);
    return stream;
  }

  stopVideoFeed() {
    if (this.frameInterval !== null) {
      window.clearInterval(this.frameInterval);
      this.frameInterval = null;
    }
    if (this.videoStream) {
      this.videoStream.getTracks().forEach(t => t.stop());
      this.videoStream = null;
    }
    if (this.hiddenVideo) {
      this.hiddenVideo.srcObject = null;
      this.hiddenVideo = null;
    }
    this.prevLuminance = null;
    const prevSource = this.videoSource;
    this.videoSource = "none";
    if (prevSource !== "none") {
      this.events.onVideoStreamChange?.("none", null);
    }
  }

  private captureAndEmitFrame() {
    if (!this.ready || !this.hiddenVideo || !this.offscreenCanvas || !this.diffCanvas) return;
    const video = this.hiddenVideo;
    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return;

    // 1. Pixel-diff delta filtering: skip sending duplicate frames when screen/camera is static
    const dCtx = this.diffCanvas.getContext("2d", { willReadFrequently: true });
    if (dCtx) {
      dCtx.drawImage(video, 0, 0, DELTA_HASH_GRID, DELTA_HASH_GRID);
      const pixels = dCtx.getImageData(0, 0, DELTA_HASH_GRID, DELTA_HASH_GRID).data;
      const lum = new Uint8Array(DELTA_HASH_GRID * DELTA_HASH_GRID);
      let diffSum = 0;
      for (let i = 0, p = 0; i < pixels.length; i += 4, p += 1) {
        const y = Math.round(0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]);
        lum[p] = y;
        if (this.prevLuminance) {
          diffSum += Math.abs(y - this.prevLuminance[p]);
        }
      }
      if (this.prevLuminance) {
        const mad = diffSum / lum.length;
        if (mad < DELTA_CHANGE_THRESHOLD) {
          return;
        }
      }
      this.prevLuminance = lum;
    }

    // 2. Off-screen canvas downscaling around 768x768 preserving aspect ratio
    const scale = Math.min(1, MAX_VIDEO_DIMENSION / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(64, Math.round(video.videoWidth * scale));
    const height = Math.max(64, Math.round(video.videoHeight * scale));
    this.offscreenCanvas.width = width;
    this.offscreenCanvas.height = height;

    const ctx = this.offscreenCanvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, width, height);
    const dataUrl = this.offscreenCanvas.toDataURL("image/jpeg", 0.8);
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx === -1) return;
    const base64 = dataUrl.slice(commaIdx + 1);

    this.sendRaw({
      type: "realtimeInput",
      video: {
        mimeType: "image/jpeg",
        data: base64,
      },
    });
  }

  private captureHighResSnapshot(): { data: string; width: number; height: number } | null {
    const video = this.hiddenVideo;
    if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.94);
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx === -1) return null;
    return {
      data: dataUrl.slice(commaIdx + 1),
      width: canvas.width,
      height: canvas.height,
    };
  }

  private enqueuePcmAudio(base64: string, mimeType: string) {
    const rateMatch = /rate=(\d+)/i.exec(mimeType);
    const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
    const bytes = base64ToUint8Array(base64);
    const pcm16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    if (pcm16.length === 0) return;

    if (!this.playbackCtx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.playbackCtx = new Ctx({ sampleRate });
      this.nextPlaybackTime = this.playbackCtx.currentTime;
    }
    const ctx = this.playbackCtx;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }

    const buffer = ctx.createBuffer(1, pcm16.length, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm16.length; i += 1) {
      channel[i] = pcm16[i] / 32768;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    const startAt = Math.max(ctx.currentTime + 0.015, this.nextPlaybackTime);
    src.start(startAt);
    this.nextPlaybackTime = startAt + buffer.duration;
    this.activeSources.add(src);
    src.onended = () => {
      this.activeSources.delete(src);
    };
  }

  flushAudioPlayback() {
    for (const src of this.activeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore already-stopped sources
      }
    }
    this.activeSources.clear();
    if (this.playbackCtx) {
      this.nextPlaybackTime = this.playbackCtx.currentTime;
    }
  }

  disconnect() {
    this.stopMicrophone();
    this.stopVideoFeed();
    this.flushAudioPlayback();
    if (this.playbackCtx) {
      void this.playbackCtx.close().catch(() => undefined);
      this.playbackCtx = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.ready = false;
    this.pendingOutgoing = [];
  }
}
