const version = "1.5.0";

const rules = [
  {
    type: "input",
    field: "baseUrl",
    title: "H3 网关地址",
    value: "http://192.168.0.152:8790",
    props: { placeholder: "http://192.168.0.152:8790" },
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

export default {
  id: "minimaxH3",
  label: "MiniMax-H3（昇腾 910B 全能版）",
  version,
  readme:
    "国产昇腾 910B1 集群部署的 MiniMax-H3 全能音视频引擎（`minimax-h3-v1.5.0`）：\n" +
    "- **极速通道 (`minimax-h3-fast`)**：pi-H3 1.5 2+1 步，1080p 5 秒仅约 16–17 秒，支持 6 种画幅与 15 秒一镜到底。\n" +
    "- **全能通道 (`minimax-h3-omni`)**：支持图生视频（I2V）、首尾帧过渡（FL2VA）与外部音频锁定驱动口型。\n" +
    "- **许可提示**：成片须保留 MiniMax H3 标识，禁止在美/欧/英/韩等受限地区分发。",
  rules,
  models: [
    {
      id: "minimax-h3-fast",
      label: "MiniMax-H3 极速版（速度优先 · 1080p ~16s/5s · 1×配额）",
      type: "video",
      index: 1,
      mode: ["text"],
      audio: true,
      tags: [
        { text: "速度优先", style: "primary" },
        { text: "音画同步", style: "success" },
      ],
      durationResolutionMap: [
        {
          duration: [5, 8, 10, 15],
          resolution: ["1080p", "768p", "540p"],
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
      id: "minimax-h3-omni",
      label: "MiniMax-H3 电影高精版（画质优先 · BF16 25步 · 含图生/首尾帧/音频）",
      type: "video",
      index: 2,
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
        { text: "画质优先", style: "warning" },
        { text: "BF16全精", style: "success" },
      ],
      durationResolutionMap: [
        {
          duration: [5, 8, 10, 15],
          resolution: ["1080p", "768p", "540p"],
          ratio: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
        },
      ],
    },
  ],

  async getBalance() {
    const baseUrl = String(this.config.baseUrl || "http://192.168.0.152:8790").replace(/\/+$/, "");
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
    const isOmni =
      request.model === "minimax-h3-omni" ||
      Boolean(request.firstFrame || request.lastFrame || (request.audios && request.audios.length > 0));
    const mult = !isOmni ? 1.0 : request.resolution === "540p" ? 3.5 : 6.0;
    const units = Number(((sec * mult) / 30).toFixed(3));
    return {
      price: `预计消耗 ${units} 支`,
      tips: isOmni ? `全能通道按 ${mult}× 配额计费（失败自动退回）` : "极速通道按 1.0× 配额计费（失败自动退回）",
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
    const baseUrl = String(this.config.baseUrl || "http://192.168.0.152:8790").replace(/\/+$/, "");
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
    const useOmni = request.model === "minimax-h3-omni" || Boolean(firstFrame || lastFrame || sourceAudio);

    const payload: Record<string, unknown> = {
      model: useOmni ? "minimax-h3-omni" : "minimax-h3-fast",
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

    const deadline = Date.now() + 25 * 60 * 1000;
    while (Date.now() < deadline) {
      if (this.signal?.aborted) throw new Error("任务已取消");
      await new Promise((r) => setTimeout(r, 2000));
      const stResp = await this.tool.fetch(`${baseUrl}/v1/videos/${jobId}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: this.signal,
      });
      if (!stResp.ok) {
        throw new Error(`查询任务失败 (${stResp.status})：${this.tool.errorMessage(await stResp.text())}`);
      }
      const st = (await stResp.json()) as { status: string; error?: { message?: string } };
      if (st.status === "completed") {
        const dl = await this.tool.fetch(`${baseUrl}/v1/videos/${jobId}/content`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: this.signal,
        });
        if (!dl.ok) throw new Error(`下载成片失败 (${dl.status})`);
        const bytes = new Uint8Array(await dl.arrayBuffer());
        return [{ mediaType: "video", type: "binary", data: bytes, mimeType: "video/mp4", name: `${jobId}.mp4` }];
      }
      if (st.status === "failed" || st.status === "cancelled" || st.status === "error") {
        const err = new Error(st.error?.message || "MiniMax-H3 生成失败") as Error & { code?: string };
        err.code = "MEDIA_TASK_FAILED";
        throw err;
      }
    }
    throw new Error("MiniMax-H3 生成超时");
  },

  async resumeTask(data: { jobId?: string; baseUrl?: string }) {
    const baseUrl = String(data.baseUrl || this.config.baseUrl || "http://192.168.0.152:8790").replace(/\/+$/, "");
    const apiKey = String(this.config.apiKey || "").trim();
    const jobId = String(data.jobId || "");
    if (!jobId) throw new Error("缺少恢复任务 ID");
    const deadline = Date.now() + 25 * 60 * 1000;
    while (Date.now() < deadline) {
      if (this.signal?.aborted) throw new Error("任务已取消");
      const stResp = await this.tool.fetch(`${baseUrl}/v1/videos/${jobId}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: this.signal,
      });
      if (!stResp.ok) throw new Error(`恢复查询失败 (${stResp.status})`);
      const st = (await stResp.json()) as { status: string; error?: { message?: string } };
      if (st.status === "completed") {
        const dl = await this.tool.fetch(`${baseUrl}/v1/videos/${jobId}/content`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: this.signal,
        });
        if (!dl.ok) throw new Error(`下载成片失败 (${dl.status})`);
        return [
          {
            mediaType: "video",
            type: "binary",
            data: new Uint8Array(await dl.arrayBuffer()),
            mimeType: "video/mp4",
            name: `${jobId}.mp4`,
          },
        ];
      }
      if (st.status === "failed" || st.status === "cancelled" || st.status === "error") {
        const err = new Error(st.error?.message || "MiniMax-H3 生成失败") as Error & { code?: string };
        err.code = "MEDIA_TASK_FAILED";
        throw err;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error("MiniMax-H3 恢复任务超时");
  },
};
