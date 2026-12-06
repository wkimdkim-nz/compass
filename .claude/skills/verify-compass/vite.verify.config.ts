// Verification scaffolding, used only by ./verify. It is web/vite.config.ts with one change: the
// /api proxy aims at this run's API instead of the fixed http://localhost:5111, so a verification
// stack can run beside a developer's own. Run from web/, where vite and the plugins resolve.
import base from "../../../web/vite.config";

const target = process.env.VERIFY_API_URL;
if (!target) throw new Error("VERIFY_API_URL is not set; start the SPA through ./verify up");

export default {
  ...base,
  server: {
    ...base.server,
    proxy: { "/api": { ...base.server.proxy["/api"], target } },
  },
};
