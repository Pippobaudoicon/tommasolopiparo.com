import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "my-website",
    compatibilityDate: "2026-12-08",
    domains: ["tommasolopiparo.com"],
    workersDev: true,
    observability: { enabled: true },
    assets: { notFoundHandling: "single-page-application" },
  },
});
