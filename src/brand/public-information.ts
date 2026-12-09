/** Public consent-screen information. No credentials or server dependencies. */
export const PUBLIC_INFORMATION = {
  origin: "https://www.haulspan.app",
  supportEmail: "exadotllc@gmail.com",
  effectiveDate: "2026-09-16",
  effectiveDateLabel: "September 16, 2026",
  links: [
    { href: "/about", label: "About Haulspan" },
    { href: "/privacy", label: "Privacy policy" },
    { href: "/terms", label: "Terms of service" },
  ],
} as const;
