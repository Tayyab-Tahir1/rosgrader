import type { MetadataRoute } from "next";

/** The installable app (PWA). Colours: the logo tile and the dark theme's background (globals.css graphite-950). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "ROSGrader",
    short_name: "ROSGrader",
    description: "Grading hub for IAS0220 ROS assignments.",
    start_url: "/queue",
    scope: "/",
    display: "standalone",
    background_color: "#0f1215",
    theme_color: "#16191d",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
