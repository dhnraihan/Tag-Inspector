/*
 * Vitest config.
 * - Only `*.test.js` files run; the fixtures page and helper scripts are not tests.
 * - Node environment: lib/*.js are pure classic scripts (no DOM required).
 * - preserveSymlinks keeps Vite from shelling out to `net use` for real-path
 *   probing on Windows (it fails in restricted shells and is not needed here).
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { preserveSymlinks: true },
  test: {
    include: ["test/**/*.test.js"],
    environment: "node"
  }
});
