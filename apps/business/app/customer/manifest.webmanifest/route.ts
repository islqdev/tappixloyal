export function GET() {
  return Response.json({
    id: "/customer", name: "Tappix — карта клиента", short_name: "Tappix",
    start_url: "/customer", scope: "/customer", display: "standalone",
    lang: "ru", background_color: "#f5f6f8", theme_color: "#ffffff",
    icons: [{ src: "/tappix-mark.png", sizes: "256x256", type: "image/png", purpose: "any" }],
  }, { headers: { "Content-Type": "application/manifest+json" } });
}
