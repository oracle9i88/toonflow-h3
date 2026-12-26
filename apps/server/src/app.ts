import logger from "morgan";
import express from "express";
import cors from "cors";
import { dirname, resolve } from "node:path";
import { lstat, mkdir, readdir, unlink } from "@toonflow/file";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import minimaxH3ProviderSource from "../../../deploy/minimaxH3.ts" with { type: "text" };
import type { Request, Response, NextFunction } from "express";
import buildRoute from "@/core";
import { errorFromCause } from "@/lib/responseFormat";
import desktopRequest from "@/lib/desktop";
import { getRuntimePlatform } from "@/lib/platform";
import initializePlugins from "@/utils/plugins/initialize";
import { languageRequest, setLocaleFallback, translateError, translateMessage } from "@/lib/i18n";
import { detectLocale, normalizeLocale } from "@toonflow/i18n";
import type { ResolveModelRunner } from "@/types/localModels";
import { configureModelRunners } from "@/utils/localModel/runners";
import { prepareProjectsRoot, readStartup } from "@/utils/multiTenant/mode";
import { createAdminPath, updateStartupFile } from "@/utils/multiTenant/startup";
import { prepareDatabase } from "@/utils/database";
import { prepareStorage } from "@/utils/storage";
import type { RunMode } from "@/utils/multiTenant/mode";

export async function createApp({
  webRoot,
  appVersion = "",
  dataDirectory,
  toolsRoot,
  nodesRoot,
  extRoot,
  skillsRoot,
  agentsRoot,
  pluginRevision,
  resolveModelRunner,
  mode,
  startup: initialStartup,
}: {
  webRoot: string;
  appVersion?: string;
  dataDirectory?: string;
  toolsRoot?: string;
  nodesRoot?: string;
  extRoot?: string;
  skillsRoot?: string;
  agentsRoot?: string;
  pluginRevision?: string;
  resolveModelRunner?: ResolveModelRunner;
  mode?: RunMode;
  startup?: Awaited<ReturnType<typeof readStartup>>;
}) {
  // 先读启动配置再打开配置文件，避免多租户初始化时读取或清理单机设置。
  const directory = resolve(dataDirectory ?? process.env.TOONFLOW_DATA_DIR ?? resolve(import.meta.dirname, "../../../data"));
  process.env.TOONFLOW_DATA_DIR = directory;
  let startup = mode === undefined && initialStartup ? initialStartup : await readStartup(directory, mode);
  process.env.TOONFLOW_MODE = startup.mode;
  const { default: conf } = await import("@/utils/conf");
  const { prepareDeployment, deploymentInitialized } = await import("@/utils/multiTenant/deployment");
  for (let hop = 0; ; hop++) {
    await prepareDatabase(dirname(conf.path), startup);
    if (startup.mode !== "multiTenant" || !await prepareDeployment(dirname(conf.path), webRoot, appVersion)) break;
    if (hop >= 8) throw new Error("数据源连续切换次数过多，请核对启动配置");
    startup = await readStartup(directory, startup.mode);
  }
  // 文件存储同样在加载路由前确定，单机与多租户相同：没有配置时是本机磁盘，配置了云端存储时项目文件全部放在存储里。
  const storageRoot = await prepareStorage(dirname(conf.path), startup);
  if (startup.mode === "multiTenant") await prepareProjectsRoot(dirname(conf.path), startup.projectsDirectory, storageRoot);
  const providerDirectory = resolve(dirname(conf.path), "providers");
  const providerDirectoryInfo = await lstat(providerDirectory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (providerDirectoryInfo) {
    if (providerDirectoryInfo.isSymbolicLink() || !providerDirectoryInfo.isDirectory()) throw new Error("供应商目录不能是符号链接或文件");
    // ACT: 迁移清理已移除的内置适配文件及上游官方收费供应商（toonflow.ts），防止旧登录缓存误触发充值扣费。
    for (const file of await readdir(providerDirectory, { withFileTypes: true })) {
      const lower = file.name.toLowerCase();
      if ((lower !== "tfrouter.ts" && lower !== "toonflow.ts" && !lower.startsWith("._")) || (!file.isFile() && !file.isSymbolicLink())) continue;
      await unlink(resolve(providerDirectory, file.name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  }
  // 独立部署版永久禁用并清理残留的上游 Toonflow 官方账号与供应商缓存
  const savedSettings = conf.get("settings", {}) as Record<string, unknown>;
  if (savedSettings.toonflowAccount || savedSettings.toonflowProvider) {
    conf.set("settings.toonflowAccount", null);
    conf.set("settings.toonflowProvider", null);
  }
  // 自动预装并在版本升级时热更新 MiniMax-H3 供应商插件（保留用户在数据库中的 apiKey 等配置）
  await mkdir(providerDirectory, { recursive: true }).catch(() => {});
  const h3ProviderPath = resolve(providerDirectory, "minimaxH3.ts");
  const bundledH3Ver = minimaxH3ProviderSource.match(/const version\s*=\s*"([^"]+)"/)?.[1] || "1.6.0";
  const currentH3Raw = await readFile(h3ProviderPath, "utf8").catch(() => "");
  const currentH3Ver = currentH3Raw.match(/const version\s*=\s*"([^"]+)"/)?.[1] || "";
  if (!currentH3Raw || currentH3Ver !== bundledH3Ver) {
    await writeFile(h3ProviderPath, minimaxH3ProviderSource, "utf8").catch(() => {});
  }
  setLocaleFallback(() => normalizeLocale((conf.get("settings", {}).ui as { language?: unknown } | undefined)?.language)
    ?? detectLocale([Intl.DateTimeFormat().resolvedOptions().locale]));
  // 用云端文件存储时插件以存储为准：先从存储取回插件和内置插件的安装标记，再装内置插件，装完再同步一次后加载路由。
  const { pluginSyncTrigger, requestPluginSync, startPluginSync } = await import("@/utils/plugins/sync");
  await requestPluginSync();
  if (dataDirectory && toolsRoot)
    await initializePlugins(resolve(dataDirectory, "tools"), toolsRoot, /^[a-z][a-zA-Z0-9]*\.tool\.js$/, pluginRevision);
  if (dataDirectory && nodesRoot) await initializePlugins(resolve(dataDirectory, "nodes"), nodesRoot, /^[a-z][a-zA-Z0-9]*\.umd\.js$/, pluginRevision);
  if (dataDirectory && extRoot) {
    const { default: initializeExt } = await import("@/utils/plugins/initializeExt");
    await initializeExt(resolve(dataDirectory, "ext"), extRoot, pluginRevision);
  }
  // ACT: 技能和团队只补首次安装，保留用户修改。
  if (dataDirectory && skillsRoot) await initializePlugins(resolve(dataDirectory, "skills"), skillsRoot);
  if (dataDirectory && agentsRoot) await initializePlugins(resolve(dataDirectory, "agents"), agentsRoot);
  await startPluginSync();
  const app = express();
  app.locals.appVersion = appVersion;
  app.locals.multiTenant = { enabled: startup.mode === "multiTenant", port: startup.port, locked: startup.locked, webRoot };
  if (startup.mode === "multiTenant") {
    // 启动参数只决定本次运行模式，补写入口不能把临时指定的模式永久保存。
    const adminPath = startup.adminPath ?? (await updateStartupFile(dirname(conf.path), saved => ({
      mode: "standalone", ...saved, adminPath: saved?.adminPath ?? createAdminPath(),
    }))).adminPath!;
    app.locals.multiTenant.adminPath = adminPath;
    app.use((req, res, next) => {
      if (req.path === adminPath || req.path === adminPath + "/") {
        if (req.method !== "GET" && req.method !== "HEAD") return res.sendStatus(404);
        return res.set({ "Cache-Control": "no-store", "Referrer-Policy": "strict-origin" }).sendFile(resolve(webRoot, "index.html"));
      }
      // 只剥掉真实后台入口，继续走同一套接口、权限与审计，日志不含随机路径。
      if (req.path.startsWith(adminPath + "/api/")) {
        res.locals.adminPath = adminPath;
        req.originalUrl = req.url = req.url.slice(adminPath.length);
      }
      next();
    });
  }
  // ACT: 内置身份取自当前发行包的目录，不依赖作者或安装记录；更新后的同名插件仍属于内置插件。
  app.locals.builtinPlugins = Object.fromEntries(await Promise.all(
    Object.entries({ tool: toolsRoot, node: nodesRoot, ext: extRoot, skill: skillsRoot, agent: agentsRoot }).map(async ([type, root]) => {
      const entries = root ? await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      }) : [];
      const extNameFromFile = type === "ext" ? (await import("@/utils/plugins/ext")).extNameFromFile : undefined;
      const pattern = type === "tool" ? /^[a-z][a-zA-Z0-9]*\.tool\.js$/ : /^[a-z][a-zA-Z0-9]*\.umd\.js$/;
      const names = entries.filter(entry => type === "skill" || type === "agent" ? entry.isDirectory() : entry.isFile() && (extNameFromFile ? !!extNameFromFile(entry.name) : pattern.test(entry.name)))
        .map(entry => entry.isDirectory() ? entry.name : extNameFromFile ? extNameFromFile(entry.name)! : entry.name.replace(/\.(?:tool|umd)\.js$/, ""));
      return [type, new Set(names)];
    }),
  ));

  if (getRuntimePlatform().development) {
    await buildRoute();
    app.use(logger("dev"));
  }
  app.use(cors());
  // 实时用户反馈接口（支持 Mac App 跨域直报至云端 .151 + 可选飞书/企微 Webhook 推送）
  app.post("/api/feedback", express.json({ limit: "256kb" }), async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const tags = Array.isArray(body.tags) ? body.tags.map(String).slice(0, 10) : [];
      const message = String(body.message ?? "").trim().slice(0, 2000);
      const contact = String(body.contact ?? "").trim().slice(0, 200);
      if (!tags.length && !message) {
        return res.status(400).json({ ok: false, error: "请至少选择一个标签或填写反馈内容" });
      }
      const record = {
        id: `fb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        at: new Date().toISOString(),
        tags,
        message,
        contact,
        client: String(body.client ?? "unknown").slice(0, 64),
        page: String(body.page ?? "").slice(0, 256),
        version: String(body.version ?? appVersion).slice(0, 32),
        h3_version: String(body.h3_version ?? "1.6.2").slice(0, 32),
        model_lane: String(body.model_lane ?? "").slice(0, 64),
        last_job_id: String(body.last_job_id ?? "").slice(0, 128),
        ip: String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "").slice(0, 64),
      };
      await appendFile(resolve(directory, "feedback.jsonl"), JSON.stringify(record) + "\n", "utf8");
      const webhook = process.env.FEEDBACK_WEBHOOK_URL?.trim();
      if (webhook) {
        const text = `[Toonflow-H3 实时反馈]\n标签：${tags.join(" / ") || "无"}\n内容：${message || "(无文字)"}\n联系：${contact || "未留"}\n端：${record.client} (${record.version})`;
        fetch(webhook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ msg_type: "text", content: { text }, text: { content: text } }),
        }).catch(() => {});
      }
      return res.json({ ok: true, id: record.id });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : "提交失败" });
    }
  });
  app.get("/api/feedback/list", async (req: Request, res: Response) => {
    const token = process.env.FEEDBACK_ADMIN_TOKEN || "h3-feedback-admin-2026";
    if (String(req.query.token || "") !== token) return res.status(401).json({ ok: false, error: "unauthorized" });
    const raw = await readFile(resolve(directory, "feedback.jsonl"), "utf8").catch(() => "");
    const items = raw.split("\n").filter(Boolean).map(line => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean).reverse();
    return res.json({ ok: true, count: items.length, items });
  });
  app.use(languageRequest);
  const { multiTenantAccess, prepareMultiTenant, moduleParser, moduleHandler } = await import("@/utils/multiTenant/runtime");
  app.locals.multiTenant.close = await prepareMultiTenant(webRoot);
  await deploymentInitialized();
  app.use(multiTenantAccess);
  app.use(pluginSyncTrigger);
  const { initializePluginServerRuntime } = await import("@/utils/pluginServer");
  initializePluginServerRuntime(app);
  app.use("/api/pluginServer/message", express.json({ limit: "12mb" }));
  app.use("/a2a", express.json({ limit: "2mb" }));
  app.use(["/api/workspaces/files/write", "/api/assets/save"], express.raw({ type: "application/octet-stream", limit: "100mb" }));
  app.use(moduleParser);
  app.use(express.json({ limit: "100mb" }));
  app.use(express.urlencoded({ extended: true, limit: "100mb" }));
  app.use("/api/desktop", desktopRequest);
  app.use(moduleHandler);

  const router = await import("@/router");
  router.default(app);
  const [{ createMcpRouter }, { getMcpTools, runInMcpRequest }, { authorizeMcp }, { skillResources }] = await Promise.all([
    import("@toonflow/mcp"),
    import("@/utils/mcp/tools"),
    import("@/utils/mcp/control"),
    import("@/utils/mcp/resources"),
  ]);
  app.use("/mcp", createMcpRouter({ getTools: getMcpTools, authorize: authorizeMcp, resources: skillResources,
    runInRequest: runInMcpRequest,
    translate: translateMessage,
    translateError,
  }));
  const { createA2aRouter } = await import("@/agent/a2a");
  app.use("/a2a", createA2aRouter());
  app.use(express.static(webRoot));
  // 没有对应接口的 /api 请求回统一格式的 404，不落到 Express 默认的英文 HTML；静态资源和页面路由不经过这里。
  // 这不是一次操作：多租户入口已登记的操作日志看到这个标记就不记。
  app.use("/api", (_request: Request, response: Response) => {
    response.locals.unaudited = true;
    throw Object.assign(new Error("接口不存在"), { status: 404 });
  });

  // 错误处理
  app.use((err: Error & { status?: number }, request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) return next(err);
    const body = errorFromCause(err);
    // ACT: 4xx 是已回给调用方的预期失败（如先读后建的 ENOENT、幂等建目录的 EEXIST），只记录 5xx，避免淹没真正的服务端错误。
    if (body.code >= 500) console.error(err);
    response.status(body.code).json(body);
  });

  const { initializeMobileLinkRuntime } = await import("@/utils/mobileLink");
  initializeMobileLinkRuntime(app);
  configureModelRunners(resolveModelRunner);
  return app;
}
