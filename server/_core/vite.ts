import express, { type Express, type IRouter } from "express";
import fs from "fs";
import { type Server } from "http";
import { nanoid } from "nanoid";
import path from "path";

export async function setupVite(app: IRouter, _server: Server) {
  const { createServer: createViteServer } = await import("vite");
  const vite = await createViteServer({
    server: {
      middlewareMode: true,
      hmr: false,
      watch: null,
      allowedHosts: true as const,
    },
    appType: "custom",
  });

  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;
    if (url.startsWith("/api/") || url === "/api") {
      return res.status(404).json({ message: "API route not found." });
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return next();
    }

    try {
      const cwdTemplate = path.resolve(process.cwd(), "client", "index.html");
      const clientTemplate = fs.existsSync(cwdTemplate)
        ? cwdTemplate
        : path.resolve(import.meta.dirname, "../..", "client", "index.html");

      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${nanoid()}"`
      );
      const page = await vite.transformIndexHtml(url, template);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

export function serveStatic(app: Express) {
  const cwdDist = path.resolve(process.cwd(), "dist");
  const distPath = fs.existsSync(cwdDist)
    ? cwdDist
    : path.resolve(import.meta.dirname, "../..", "dist");
  if (!fs.existsSync(distPath)) {
    console.error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`
    );
  }

  app.use(express.static(distPath));

  app.get("/404", (_req, res) => {
    res.status(404).setHeader("X-Robots-Tag", "noindex, nofollow").sendFile(path.resolve(distPath, "index.html"));
  });

  app.use("*", (req, res, next) => {
    const rawUrl = req.originalUrl || req.path || "";
    const cleanUrl = rawUrl.split("?")[0] || "/";
    if (cleanUrl.startsWith("/api/") || cleanUrl === "/api") {
      return res.status(404).json({ message: "API route not found." });
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return next();
    }

    const isHome = cleanUrl === "/" || cleanUrl === "";
    const isLogin = cleanUrl === "/login" || cleanUrl === "/auth/callback";
    const isShare = /^\/share\/[a-zA-Z0-9_-]+$/.test(cleanUrl);

    if (isHome || isLogin || isShare) {
      if (!isHome) {
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
      }
      return res.sendFile(path.resolve(distPath, "index.html"));
    }

    return res.status(404).setHeader("X-Robots-Tag", "noindex, nofollow").sendFile(path.resolve(distPath, "index.html"));
  });
}
