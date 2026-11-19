# Optional: maintenance page from Cloudflare when the computer is off

The app's own supervisor (`npm run serve`) already shows the bilingual "Trwa aktualizacja / We're updating" page while the app restarts, is being updated or is in maintenance mode. It can't do that when **the whole computer** is off or rebooting (Windows Update, a power cut): then Cloudflare shows its own error page (502, 530 "Argo Tunnel error"). Phones that opened the app before already get the maintenance page from the app's service worker; this Worker covers everyone else.

`maintenance-worker.js` passes every request on to the app unchanged. Only when the app can't be reached (Cloudflare's 502/503/504 or 520–530, or the connection fails) does a page being opened get the maintenance page (HTTP 503, not cached, `Retry-After: 15`); the page checks every 10 seconds and reloads itself when the app is back. API calls get `503 {"error":"maintenance"}`. Nothing else changes: the tunnel, the app and its addresses stay as they are.

Requirements: the domain is on Cloudflare and the app is reached through the Cloudflare Tunnel (docs/INSTALL.md §7). The free Workers plan allows 100,000 requests a day, far more than the workshop needs; every request to the app counts (pages, images, API calls).

## Set it up (once)

1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Create Worker** (start from "Hello World"). Name it e.g. `jkn-maintenance` → **Deploy**.
2. **Edit code**: delete everything in the editor, paste the whole content of `deploy/cloudflare/maintenance-worker.js` from the app folder, **Deploy**.
3. Worker → **Settings** → **Domains & Routes** → **Add** → **Route**:
   - Zone: `jknmotors.pl`
   - Route: `app.jknmotors.pl/*` (the app's address from `APP_URL`, followed by `/*`)
   - Failure mode: **Fail open (proceed)**, so that if the daily request limit were ever reached, requests still go straight to the app.

   Add a **Route**, not a "Custom Domain": a custom domain would take the address away from the tunnel.
4. Leave the `workers.dev` address of the Worker disabled (Settings → Domains & Routes), it isn't needed.

## Check it

On the server, stop the app for a moment: `Stop-ScheduledTask "JKN Motors"`. Open the app's address on a phone (mobile data, not the workshop Wi-Fi if it bypasses Cloudflare): the maintenance page appears in both languages. Start it again with `Start-ScheduledTask "JKN Motors"`; within about 10 seconds after the app is up, the page reloads into the app.

## After changing the maintenance page

`public/maintenance.html` is copied into the Worker (a Worker can't read files from the server). After editing the page:

```bash
npx tsx scripts/build-cf-worker.ts
```

then repeat step 2 (paste and Deploy). A unit test fails while the copy in `maintenance-worker.js` differs from the page.

## Remove it

Worker → Settings → Domains & Routes → delete the route (or delete the Worker). The app keeps working exactly as before.
