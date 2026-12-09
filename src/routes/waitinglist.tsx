import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { EternaWaitlistCounter } from "@/components/waitlist/EternaWaitlistCounter";
import { joinWaitlist, type JoinWaitlistResult } from "@/lib/waitlist/public.functions";
// Deliberately imported from country-codes.ts (not shared.ts) — shared.ts
// pulls in libphonenumber-js for server-side validation, which this public
// page's client bundle has no need to carry just to render dropdown labels.
import { COUNTRY_CODES } from "@/lib/waitlist/country-codes";
import { ShieldHalf, ShieldCheck, Copy, Check, ArrowRight } from "lucide-react";

export const Route = createFileRoute("/waitinglist")({
  head: () => ({
    meta: [
      { title: "Eterna Early Access — Personal Digital Protection" },
      {
        name: "description",
        content:
          "Join Eterna Early Access and be among the first to access next-generation personal digital protection.",
      },
    ],
  }),
  component: WaitlistPage,
});

function GridBackdrop() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{
        backgroundImage:
          "linear-gradient(rgba(30,123,255,0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(30,123,255,0.06) 1px, transparent 1px)",
        backgroundSize: "44px 44px",
        maskImage: "radial-gradient(ellipse 80% 60% at 50% 0%, black 40%, transparent 90%)",
        WebkitMaskImage: "radial-gradient(ellipse 80% 60% at 50% 0%, black 40%, transparent 90%)",
      }}
    />
  );
}

function WaitlistPage() {
  const referralCodeFromUrl = useMemo(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("ref");
  }, []);

  const submit = useServerFn(joinWaitlist);
  const formRenderedAt = useRef(Date.now());

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [countryCode, setCountryCode] = useState("+91");
  const [consent, setConsent] = useState(false);
  const [hpField, setHpField] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<JoinWaitlistResult | null>(null);

  const canSubmit = fullName.trim().length >= 2 && email.trim() && phone.trim() && consent;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await submit({
        data: {
          full_name: fullName.trim(),
          email: email.trim(),
          phone: phone.trim(),
          country_code: countryCode,
          consent_marketing: true,
          referral_code: referralCodeFromUrl ?? undefined,
          hp_field: hpField,
          form_rendered_at: formRenderedAt.current,
        },
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-white text-slate-900 relative">
      <GridBackdrop />

      <header className="relative border-b border-slate-200/80">
        <div className="max-w-5xl mx-auto px-6 py-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div
              className="size-9 rounded-xl grid place-items-center text-white"
              style={{ background: "linear-gradient(135deg,#1037A6,#1E5EFF)" }}
            >
              <ShieldHalf className="size-4.5" />
            </div>
            <div>
              <div className="font-semibold leading-tight">ETERNA</div>
              <div className="text-[9px] tracking-[0.22em] text-slate-400 font-semibold leading-tight">
                PERSONAL PROTECTION
              </div>
            </div>
          </div>
          <Link to="/auth" className="text-sm text-slate-500 hover:text-slate-900 transition">
            Sign in
          </Link>
        </div>
      </header>

      <main className="relative max-w-3xl mx-auto px-6 py-16 md:py-24">
        {result && result.ok && !result.already_registered ? (
          <ConfirmationView result={result} />
        ) : result && result.ok && result.already_registered ? (
          <AlreadyRegisteredView />
        ) : (
          <>
            <div className="text-center">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-[11px] font-semibold tracking-wide text-blue-700 uppercase">
                Eterna Early Access
              </div>
              <h1 className="mt-6 text-4xl md:text-5xl font-semibold tracking-tight leading-[1.1]">
                Your digital identity
                <br />
                needs protection.
              </h1>
              <p className="mt-4 text-slate-500 max-w-xl mx-auto leading-relaxed">
                Join Eterna Early Access and be among the first to access next-generation personal
                digital protection.
              </p>

              <div className="mt-8 inline-flex flex-col items-center">
                <div className="text-3xl font-bold tracking-tight" style={{ color: "#1E5EFF" }}>
                  <EternaWaitlistCounter />
                </div>
                <div className="text-[10px] tracking-[0.2em] text-slate-400 font-semibold mt-1">
                  EARLY ACCESS WAITLIST
                </div>
              </div>
            </div>

            <form
              onSubmit={handleSubmit}
              className="mt-12 mx-auto max-w-md bg-white border border-slate-200 rounded-2xl p-6 md:p-8 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_12px_32px_-16px_rgba(30,94,255,0.15)]"
            >
              {/* Honeypot — hidden from real visitors, invisible to screen readers */}
              <input
                type="text"
                name="company_website"
                tabIndex={-1}
                autoComplete="off"
                value={hpField}
                onChange={(e) => setHpField(e.target.value)}
                className="absolute -left-[9999px] w-px h-px opacity-0"
                aria-hidden="true"
              />

              <div className="space-y-4">
                <div>
                  <Label className="text-xs uppercase tracking-wider text-slate-500">
                    Full Name
                  </Label>
                  <Input
                    className="mt-1.5"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Your full name"
                    required
                  />
                </div>
                <div>
                  <Label className="text-xs uppercase tracking-wider text-slate-500">
                    Email Address
                  </Label>
                  <Input
                    className="mt-1.5"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </div>
                <div>
                  <Label className="text-xs uppercase tracking-wider text-slate-500">
                    Phone Number
                  </Label>
                  <div className="mt-1.5 flex gap-2">
                    <select
                      value={countryCode}
                      onChange={(e) => setCountryCode(e.target.value)}
                      className="h-10 rounded-md border border-slate-300 bg-white px-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 w-[104px]"
                    >
                      {COUNTRY_CODES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                    <Input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="Mobile number"
                      required
                      className="flex-1"
                    />
                  </div>
                </div>

                <label className="flex items-start gap-2.5 pt-1">
                  <Checkbox
                    checked={consent}
                    onCheckedChange={(v) => setConsent(Boolean(v))}
                    className="mt-0.5"
                  />
                  <span className="text-xs text-slate-500 leading-relaxed">
                    I agree to receive updates about Eterna Early Access and consent to Eterna's{" "}
                    <Link to="/privacy" className="text-blue-600 hover:underline">
                      Privacy Policy
                    </Link>
                    .
                  </span>
                </label>

                {error && <div className="text-sm text-red-600">{error}</div>}

                <Button
                  type="submit"
                  disabled={!canSubmit || submitting}
                  className="w-full h-11 text-white font-semibold"
                  style={{ background: "linear-gradient(90deg,#1037A6,#1E5EFF)" }}
                >
                  {submitting ? "Joining…" : "JOIN ETERNA"}
                </Button>
              </div>
            </form>

            <div className="mt-6 text-center text-[10px] tracking-[0.25em] text-slate-400 font-semibold">
              EARLY ACCESS · PRIVATE · SECURE
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function AlreadyRegisteredView() {
  return (
    <div className="mx-auto max-w-md text-center bg-white border border-slate-200 rounded-2xl p-8 shadow-sm">
      <ShieldCheck className="size-10 mx-auto text-blue-600" />
      <h2 className="mt-4 text-xl font-semibold">You're already an Eterna member</h2>
      <p className="mt-2 text-sm text-slate-500">
        This identity is already registered with Eterna.
      </p>
      <Link to="/auth">
        <Button className="mt-6" style={{ background: "linear-gradient(90deg,#1037A6,#1E5EFF)" }}>
          Sign in to your account
        </Button>
      </Link>
    </div>
  );
}

function ConfirmationView({
  result,
}: {
  result: Extract<JoinWaitlistResult, { ok: true; already_registered: false }>;
}) {
  const [copied, setCopied] = useState(false);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(result.referral_url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable — no-op */
    }
  };

  return (
    <div className="mx-auto max-w-lg">
      <div className="text-center">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-semibold tracking-wide text-emerald-700 uppercase">
          Access Request Received
        </div>
        <h1 className="mt-5 text-3xl font-semibold tracking-tight">Welcome to Eterna.</h1>
      </div>

      <div className="mt-8 rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
        <div className="grid grid-cols-2 divide-x divide-slate-200 border-b border-slate-200">
          <div className="p-5">
            <div className="text-[10px] tracking-[0.2em] text-slate-400 font-semibold">
              WAITLIST POSITION
            </div>
            <div className="mt-1.5 text-2xl font-bold text-slate-900">
              #{result.waitlist_number.toLocaleString()}
            </div>
          </div>
          <div className="p-5">
            <div className="text-[10px] tracking-[0.2em] text-slate-400 font-semibold">STATUS</div>
            <div className="mt-1.5 text-sm font-semibold text-blue-700">EARLY ACCESS PENDING</div>
          </div>
        </div>
        <div className="p-5 flex items-center gap-3">
          <div className="size-9 rounded-lg grid place-items-center bg-blue-50 text-blue-600 shrink-0">
            <ShieldHalf className="size-4.5" />
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-900">Digital Protection</div>
            <div className="text-xs text-slate-500">Awaiting activation</div>
          </div>
        </div>
      </div>

      <p className="mt-6 text-center text-sm text-slate-500">
        We'll notify you when your Eterna access becomes available.
      </p>

      <div className="mt-8 rounded-2xl border border-slate-200 bg-slate-50/60 p-5">
        <div className="flex items-center justify-between">
          <div className="text-xs uppercase tracking-wider text-slate-500 font-semibold">
            Your referrals
          </div>
          <div className="text-lg font-bold text-slate-900">0</div>
        </div>
        <p className="mt-2 text-xs text-slate-500 leading-relaxed">
          Invite people you trust and move closer to priority access.
        </p>
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
          <code className="flex-1 text-xs text-slate-600 truncate">{result.referral_url}</code>
          <button
            type="button"
            onClick={copyLink}
            className="shrink-0 text-blue-600 hover:text-blue-700"
            aria-label="Copy referral link"
          >
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          </button>
        </div>
      </div>

      <Link
        to="/auth"
        className="mt-8 flex items-center justify-center gap-1.5 text-sm text-slate-500 hover:text-slate-800"
      >
        Already invited? Sign in <ArrowRight className="size-3.5" />
      </Link>
    </div>
  );
}
