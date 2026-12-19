import dotenv from "dotenv";
dotenv.config({ override: true });
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const prodBundle = path.resolve(process.cwd(), "dist", "server.mjs");

async function loadStartServer() {
  if (process.env.NODE_ENV === "production" && fs.existsSync(prodBundle)) {
    const mod = await import(pathToFileURL(prodBundle).href);
    return mod.startServer;
  }

  try {
    const mod = await import("./server/_core/index");
    return mod.startServer;
  } catch {
    if (fs.existsSync(prodBundle)) {
      process.env.LEXED_SERVE_STATIC = "1";
      const mod = await import(pathToFileURL(prodBundle).href);
      return mod.startServer;
    }
    const tsxLoader = "tsx/esm";
    await import(tsxLoader);
    const mod = await import("./server/_core/index.ts");
    return mod.startServer;
  }
}

const startServer = await loadStartServer();
await startServer();
