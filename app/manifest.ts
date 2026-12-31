import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Oppfolio",
    short_name: "Oppfolio",
    description:
      "Every opportunity. One portfolio. Track jobs, internships, scholarships and fellowships in one place.",
    start_url: "/",
    display: "standalone",
    background_color: "#281532",
    theme_color: "#281532",
    // SVG icons scale to any size. TODO before store submission:
    // generate PNG 192/512/maskable icons from public/logo.svg —
    // some install prompts/stores still require raster icons.
    // See docs/MOBILE-LAUNCH.md.
    icons: [
      {
        src: "/icons/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/icons/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "maskable",
      },
    ],
  };
}
