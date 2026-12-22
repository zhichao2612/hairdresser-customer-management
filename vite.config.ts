import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    allowedHosts: [
      "7651c53f-47f4-48f9-8439-e5438a9a001d--4173.eastus2.adcproxy.io",
      "7651c53f-47f4-48f9-8439-e5438a9a001d--4174.eastus2.adcproxy.io"
    ]
  },
  preview: {
    allowedHosts: [
      "7651c53f-47f4-48f9-8439-e5438a9a001d--4173.eastus2.adcproxy.io",
      "7651c53f-47f4-48f9-8439-e5438a9a001d--4174.eastus2.adcproxy.io"
    ]
  }
});
