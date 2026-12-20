import type { IncomingMessage, ServerResponse } from "node:http";
import express from "express";
import { registerRoutes } from "../server/routes";

// All API routes share a single initialization promise in the function instance.
const app = express();
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: false }));
const ready = registerRoutes(app).then(() => {
  app.use((_req, res) => res.status(404).json({message:"API endpoint not found"}));
  app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error("API request failed", error.name);
    res.status(500).json({message:"Internal server error"});
  });
});

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    await ready;
    // Preserve the original API pathname when the catch-all rewrite supplies it.
    const url = new URL(req.url || "/", "https://kavach.invalid");
    const path = url.searchParams.get("__kavach_path");
    if (path !== null) {
      url.searchParams.delete("__kavach_path");
      req.url = "/api/" + path + url.search;
    }
    return app(req, res);
  } catch {
    res.statusCode = 503;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({message:"Kavach database or server configuration unavailable"}));
  }
}
