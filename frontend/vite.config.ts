import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";

function attachSafeProxyHandlers(serviceName: string): ProxyOptions["configure"] {
  return (proxy) => {
    proxy.on(
      "error",
      (_err: Error, _req: IncomingMessage, res: ServerResponse) => {
        if (res && !res.headersSent && typeof res.writeHead === "function") {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              status: "unavailable",
              service: serviceName,
              detail: `${serviceName} is starting or offline`,
            })
          );
        }
      }
    );
  };
}

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/gw": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        timeout: 0,
        proxyTimeout: 0,
        rewrite: (path) => path.replace(/^\/gw/, ""),
        configure: attachSafeProxyHandlers("EdgeFlow Gateway"),
      },
      "/orig": {
        target: "http://127.0.0.1:8001",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/orig/, ""),
        configure: attachSafeProxyHandlers("EdgeFlow Origin"),
      },
    },
  },
});
