const version = "1.6.1";
const DEFAULT_BASE_URL = "https://1.95.69.170/h3-api";

const rules = [
  {
    type: "input",
    field: "baseUrl",
    title: "H3 网关地址",
    value: DEFAULT_BASE_URL,
    props: { placeholder: DEFAULT_BASE_URL },
    required: true,
  },
  {
    type: "input",
    field: "apiKey",
    title: "API Key",
    value: "",
    props: { type: "password", placeholder: "输入 MiniMax-H3 内测 Key" },
    required: true,
  },
  {
    type: "select",
    field: "targetFps",
    title: "输出帧率",
    value: "24",
    options: [
      { label: "24 fps（原生电影帧率）", value: "24" },
      { label: "25 fps（广电/平台标准）", value: "25" },
    ],
    required: false,
  },
] as const;

async function pollUntilDone(
  toolFetch: (input: string, init?: RequestInit) => Promise<Response>,
  errorMessage: (text: string) => string,
  baseUrl: string,
  apiKey: string,
  jobId: string,
  signal?: AbortSignal,
) {
  const deadline = Date.now() + 25 * 60 * 1000;
  let consecutiveNetErrors = 0;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("任务已取消");
    await new Promise((r) => setTimeout(r, 2000));
    let stResp: Response;
    try {
      stResp = await toolFetch(`${baseUrl}/v1/videos/${jobId}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal,
      });
      consecutiveNetErrors = 0;
    } catch (err) {
      if (signal?.aborted) throw new Error("任务已取消");
      consecutiveNetErrors += 1;
      // 移动端切后台或 Wi-Fi/5G 切换瞬断时自动退避重试，避免 47s 电影档误判失败
      if (consecutiveNetErrors <= 8) {
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      throw err instanceof Error ? err : new Error("网络连接中断，请稍后重试");
    }
    if (!stResp.ok) {
      if (stResp.status >= 502 && stResp.status <= 504 && consecutiveNetErrors < 6) {
        consecutiveNetErrors += 1;
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      throw new Error(`查询任务失败 (${stResp.status})：${errorMessage(await stResp.text())}`);
    }
    const st = (await stResp.json()) as { status: string; error?: { message?: string } };
    if (st.status === "completed") {
      const dl = await toolFetch(`${baseUrl}/v1/videos/${jobId}/content`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal,
      });
      if (!dl.ok) throw new Error(`下载成片失败 (${dl.status})`);
      const bytes = new Uint8Array(await dl.arrayBuffer());
      return [{ mediaType: "video" as const, type: "binary" as const, data: bytes, mimeType: "video/mp4", name: `${jobId}.mp4` }];
    }
    if (st.status === "failed" || st.status === "cancelled" || st.status === "error") {
      const err = new Error(st.error?.message || "MiniMax-H3 生成失败") as Error & { code?: string };
      err.code = "MEDIA_TASK_FAILED";
      throw err;
    }
  }
  throw new Error("MiniMax-H3 生成超时");
}

export default {
  id: "minimaxH3",
  label: "MiniMax-H3（v1.6.0 昇腾 910B 画质升级版）",
  version,
  readme:
    "国产昇腾 910B1 集群部署的 MiniMax-H3 全能音视频引擎（`minimax-h3-v1.6.0` · `CleanVAE` 768p 基底无网格全面升级）：\n" +
    "- **高清均衡版 (`minimax-h3-fast`)**：pi-H3 1.5 + 768p→1080p + CleanVAE，约 **27 秒/5s**，彻底消除竖纹与锯齿，人像睫毛与霓虹锐利通透（`1.0×` 配额）。\n" +
    "- **电影旗舰版 (`minimax-h3-cinema`)**：FlashGen 4-step BF16 Dense + CleanVAE，约 **47 秒/5s**，中文招牌、肤色口型与高动态水雾达电影级（`1.8×` 配额，较旧 25 步提速 2.5×）。\n" +
    "- **SeedVR2 2K/4K 电影精修**：在分辨率直接选择 **`2k`**（+1.0×）或 **`4k`**（+1.5×），.152 出片后自动走 25G 内网交 .151 四卡 SeedVR2-3B 一步扩散精修母带！\n" +
    "- **全能首尾帧版 (`minimax-h3-omni`)**：支持图生视频（I2V）、首尾帧过渡（FL2VA）与外部音频锁定驱动口型。\n" +
    "- **许可提示**：成片须保留 MiniMax H3 标识，禁止在美/欧/英/韩等受限地区分发。",
  rules,
  models: [
    {
      id: "minimax-h3-fast",
      label: "MiniMax-H3 高清均衡版（推荐 · CleanVAE 1080p ~27s · 1.0×配额）",
      type: "video",
      index: 1,
      mode: ["text"],
      audio: true,
      tags: [
        { text: "推荐默认", style: "primary" },
        { text: "CleanVAE高清", style: "success" },
      ],
      durationResolutionMap: [
        {
          duration: [5, 8, 10, 15],
          resolution: ["1080p", "2k", "4k", "768p", "540p"],
          ratio: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
        },
        {
          duration: [30],
          resolution: ["540p"],
          ratio: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
        },
      ],
    },
    {
      id: "minimax-h3-cinema",
      label: "MiniMax-H3 电影旗舰版（极致画质 · BF16 4步 1080p ~47s · 1.8×配额）",
      type: "video",
      index: 2,
      mode: ["text"],
      audio: true,
      tags: [
        { text: "电影旗舰", style: "warning" },
        { text: "BF16全精", style: "success" },
      ],
      durationResolutionMap: [
        {
          duration: [5, 8, 10, 15],
          resolution: ["1080p", "2k", "4k", "768p", "540p"],
          ratio: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
        },
      ],
    },
    {
      id: "minimax-h3-omni",
      label: "MiniMax-H3 全能首尾帧版（图生视频 / 首尾帧 / 音频锁定驱动）",
      type: "video",
      index: 3,
      mode: [
        "text",
        "singleImage",
        "startEndRequired",
        "endFrameOptional",
        "startFrameOptional",
        ["audioReference:1"],
      ],
      audio: true,
      tags: [
        { text: "图生/首尾帧", style: "warning" },
        { text: "音频驱动", style: "success" },
      ],
      durationResolutionMap: [
        {
          duration: [5, 8, 10, 15],
          resolution: ["1080p", "2k", "4k", "768p", "540p"],
          ratio: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
        },
      ],
    },
  ],

  async getBalance() {
    const baseUrl = String(this.config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
    const apiKey = String(this.config.apiKey || "").trim();
    if (!apiKey) throw new Error("请先填写 MiniMax-H3 API Key");
    const resp = await this.tool.fetch(`${baseUrl}/v1/usage`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: this.signal,
    });
    if (!resp.ok) {
      throw new Error(`查询配额失败 (${resp.status})：${this.tool.errorMessage(await resp.text())}`);
    }
    const data = (await resp.json()) as Record<string, unknown>;
    if (data.quota === "unlimited") {
      return {
        balance: 9999,
        unit: "支(30s)",
        keyBalance: null,
        totalConsumption: Number(data.used_units ?? 0),
      };
    }
    return {
      balance: Number(data.remaining_units ?? 0),
      unit: "支(30s)",
      totalConsumption: Number(data.used_units ?? 0),
      totalRecharge: Number(data.quota_units ?? 0),
    };
  },

  async getPrice(request: {
    type: string;
    model?: string;
    duration?: number;
    resolution?: string;
    firstFrame?: unknown;
    lastFrame?: unknown;
    audios?: unknown[];
  }) {
    if (request.type !== "video") return null;
    const sec = Number(request.duration ?? 5);
    const hasMedia = Boolean(request.firstFrame || request.lastFrame || (request.audios && request.audios.length > 0));
    let mult = 1.0;
    let tip = "高清均衡档按 1.0× 配额计费（失败自动退回）";
    if (hasMedia || request.model === "minimax-h3-omni") {
      mult = request.resolution === "540p" ? 3.5 : 6.0;
      tip = `全能首尾帧通道按 ${mult}× 配额计费（失败自动退回）`;
    } else if (request.model === "minimax-h3-cinema") {
      mult = 1.8;
      tip = "电影旗舰档按 1.8× 配额计费（失败自动退回）";
    }
    const enhExtra = request.resolution === "4k" ? 1.5 : request.resolution === "2k" ? 1.0 : 0;
    const totalMult = Number((mult + enhExtra).toFixed(2));
    const units = Number(((sec * totalMult) / 30).toFixed(3));
    return {
      price: `预计消耗 ${units} 支`,
      tips: enhExtra > 0 ? `${tip.replace("（失败自动退回）", "")} + SeedVR2 ${request.resolution?.toUpperCase()} 精修 (+${enhExtra}×，失败自动退回)` : tip,
      totalAmount: units,
    };
  },

  async generateVideo(request: {
    model: string;
    prompt: string;
    duration?: number;
    ratio?: string;
    resolution?: string;
    firstFrame?: { type: string; url?: string; data?: string | Uint8Array; mimeType?: string };
    lastFrame?: { type: string; url?: string; data?: string | Uint8Array; mimeType?: string };
    images?: { type: string; url?: string; data?: string | Uint8Array; mimeType?: string }[];
    audios?: { type: string; url?: string; data?: string | Uint8Array; mimeType?: string }[];
  }) {
    const baseUrl = String(this.config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
    const apiKey = String(this.config.apiKey || "").trim();
    if (!apiKey) throw new Error("请先填写 MiniMax-H3 API Key");

    const toMediaString = (item?: { type: string; url?: string; data?: string | Uint8Array; mimeType?: string }) => {
      if (!item) return undefined;
      if (item.type === "url" && item.url) return item.url;
      if (item.type === "base64" && typeof item.data === "string") {
        if (item.data.startsWith("data:")) return item.data;
        return `data:${item.mimeType || "image/png"};base64,${item.data}`;
      }
      if (item.type === "binary" && item.data instanceof Uint8Array) {
        let bin = "";
        const chunk = 0x8000;
        for (let i = 0; i < item.data.length; i += chunk) {
          bin += String.fromCharCode(...item.data.subarray(i, i + chunk));
        }
        return `data:${item.mimeType || "application/octet-stream"};base64,${btoa(bin)}`;
      }
      return undefined;
    };

    const firstFrame = toMediaString(request.firstFrame ?? request.images?.[0]);
    const lastFrame = toMediaString(request.lastFrame);
    const sourceAudio = toMediaString(request.audios?.[0]);
    const hasMedia = Boolean(firstFrame || lastFrame || sourceAudio);
    const targetModel = hasMedia
      ? "minimax-h3-omni"
      : request.model === "minimax-h3-cinema"
        ? "minimax-h3-cinema"
        : request.model === "minimax-h3-omni"
          ? "minimax-h3-omni"
          : "minimax-h3-fast";

    const payload: Record<string, unknown> = {
      model: targetModel,
      prompt: request.prompt || "",
      seconds: Math.max(4, Math.min(30, Math.round(Number(request.duration ?? 5)))),
      ratio: request.ratio || "16:9",
      resolution: request.resolution || "1080p",
      target_fps: Number(this.config.targetFps) === 25 ? 25 : 24,
    };
    if (firstFrame) payload.first_frame = firstFrame;
    if (lastFrame) payload.last_frame = lastFrame;
    if (sourceAudio) {
      payload.source_audio = sourceAudio;
      payload.audio_mode = "lock_source";
    }

    const submit = await this.tool.fetch(`${baseUrl}/v1/videos`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: this.signal,
    });
    if (!submit.ok) {
      throw new Error(`MiniMax-H3 提交失败 (${submit.status})：${this.tool.errorMessage(await submit.text())}`);
    }
    const created = (await submit.json()) as { id: string };
    const jobId = created.id;
    await this.saveTaskData?.({ jobId, baseUrl });

    return pollUntilDone(this.tool.fetch, this.tool.errorMessage, baseUrl, apiKey, jobId, this.signal);
  },

  async resumeTask(data: { jobId?: string; baseUrl?: string }) {
    const baseUrl = String(data.baseUrl || this.config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
    const apiKey = String(this.config.apiKey || "").trim();
    const jobId = String(data.jobId || "");
    if (!jobId) throw new Error("缺少恢复任务 ID");
    return pollUntilDone(this.tool.fetch, this.tool.errorMessage, baseUrl, apiKey, jobId, this.signal);
  },
};
