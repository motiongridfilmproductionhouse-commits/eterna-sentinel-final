/**
 * The single allowlist of country codes the waitlist form accepts, shared by
 * the public form's dropdown and the server-side validator so the two can
 * never drift. Deliberately dependency-free (no libphonenumber-js) so
 * client bundles that only need the display list (e.g. the public waitlist
 * page) don't pull in the phone-validation library — that import lives in
 * shared.ts, which is server-only.
 */
export const COUNTRY_CODES = [
  { code: "+91", iso: "IN", label: "IN +91" },
  { code: "+1", iso: "US", label: "US +1" },
  { code: "+44", iso: "GB", label: "UK +44" },
  { code: "+971", iso: "AE", label: "UAE +971" },
  { code: "+61", iso: "AU", label: "AU +61" },
  { code: "+65", iso: "SG", label: "SG +65" },
  { code: "+966", iso: "SA", label: "SA +966" },
  { code: "+974", iso: "QA", label: "QA +974" },
] as const;

export type CountryCode = (typeof COUNTRY_CODES)[number]["code"];

export function isSupportedCountryCode(code: string): code is CountryCode {
  return COUNTRY_CODES.some((c) => c.code === code);
}

export function getIsoForCountryCode(code: string): string | undefined {
  return COUNTRY_CODES.find((c) => c.code === code)?.iso;
}
