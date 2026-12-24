// Takes the whole website offline: Cloudflare runs this for every request (see wrangler.jsonc), so every
// address shows the notice below. No page or data is removed.
// TO BRING THE WEBSITE BACK: delete this folder and wrangler.jsonc, and push to main.

const NOTICE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Living Way: TVPC English Ministry</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f8fafc; color: #0f172a; font-family: system-ui, sans-serif; text-align: center; }
    main { padding: 32px; max-width: 520px; }
    h1 { font-size: 1.6rem; }
    p { font-size: 1.1rem; line-height: 1.6; }
  </style>
</head>
<body>
  <main>
    <h1>Living Way: TVPC English Ministry</h1>
    <p>Our website is temporarily unavailable. Please check back soon.</p>
  </main>
</body>
</html>`;

export default {
  fetch: () =>
    new Response(NOTICE, {
      status: 503, // tells search engines this is temporary
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Retry-After": "86400",
      },
    }),
};
