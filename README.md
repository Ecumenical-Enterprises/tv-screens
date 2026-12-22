# TV screens

A simple system for the lobby TVs. Staff change what each TV shows from a web
control panel, and the TVs pick up the change on their own.

- **Control panel:** `https://<your-site>.netlify.app/admin/`
- **Each TV:** `https://<your-site>.netlify.app/tv/<tv-id>-<secret>`. The panel shows each TV's exact address under **More**. The secret part keeps the address from being guessed; **Make a new address** replaces it if it leaks.

## How it works

- `public/admin/` is the control panel. It's password protected.
- `public/tv/` is the page each TV opens full screen. It checks for new content every minute and keeps showing the last content if the internet drops.
- `netlify/functions/api.mjs` and `src/api-core.mjs` are the small server. They save each TV's content, scheduled updates and pictures in Netlify Blobs.
- Scheduled updates go live at their time. The TV switches within a minute.

## Setup on Netlify (one time)

1. In Netlify: **Add new project → Import an existing project → GitHub**, then pick this repository. Leave the build settings empty and click **Deploy**.
2. In **Project configuration → Environment variables**, add `PANEL_PASSWORD` with the password staff will use. Then go to **Deploys → Trigger deploy → Deploy project** so it takes effect.
3. Open `/admin/` on the site address and sign in.

## Changing the panel password

1. In Netlify, open the project and find **Environment variables** (under **Manage**, or **Project configuration**).
2. Edit **PANEL_PASSWORD** and save.
3. Redeploy: **Deploys → Trigger deploy → Deploy project** (or **Retry deploy** on the latest version).

Everyone is asked for the new password the next time the panel talks to the server.

## TV setup (Samsung QM65C)

Home → **URL Launcher** → Settings → **Install Web App** → enter the TV's address from the panel.
To start it automatically: Menu → System → **Play via** → URL Launcher.

## Picture sizes

- Full-screen slides (designed in Canva): **1920 × 1080**, with **Full screen** ticked on the slide.
- Slides that keep the clock and ticker: about **1344 × 1000**.
- QR codes and logos: any size, PNG.

## Tests

```
npm install
npm test
```
