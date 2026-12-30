"use client";

// Sign in: an email, then the 6-digit code sent to it. Nothing here holds a
// sign-in token; the server sets the session (see @/lib/auth/sign-in).

import { Suspense, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { MailCheck } from "lucide-react";
import { Spinner } from "@/components/ui/Loading";
import Logo from "@/components/ui/Logo";
import { DEFAULT_LANDING_PATH, MEMBERSHIP_JOIN_URL } from "@/lib/constants";

const LAST_EMAIL_KEY = "linkup_last_email";
// Phones often restart the installed app while the member is in their mail
// app, so the code screen is remembered for as long as the code lasts.
const PENDING_KEY = "linkup_login_pending";
const PENDING_MS = 10 * 60_000;

type State = "idle" | "loading" | "code" | "verifying" | "error";

type SignInReply = {
  signedIn?: true;
  redirectTo?: string;
  codeSent?: true;
  suspended?: true;
  revoked?: true;
  /** Not signed in: the page a lapsed member is sent to instead. */
  goTo?: string;
  error?: string;
};

// Private windows can refuse storage; signing in must still work.
function store(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

function pendingEmail(): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "null");
    return saved && Date.now() - saved.at < PENDING_MS ? saved.email : null;
  } catch {
    return null;
  }
}

async function post(path: string, body: unknown): Promise<SignInReply> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as SignInReply;
  if (!res.ok) {
    return { error: data.error ?? "Something went wrong. Please try again." };
  }
  return data;
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [state, setState] = useState<State>("idle");
  const [errorMessage, setErrorMessage] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const pending = pendingEmail();
    if (pending) {
      setEmail(pending);
      setState("code");
      return;
    }
    try {
      const saved = localStorage.getItem(LAST_EMAIL_KEY);
      if (saved) setEmail(saved);
    } catch {}
  }, []);

  /** True when the reply took them off this screen. */
  function leave(reply: SignInReply): boolean {
    if (reply.suspended) router.replace("/auth/error?reason=suspended");
    else if (reply.goTo) router.replace(reply.goTo);
    else if (reply.revoked) router.replace("/membership-required?reason=contact");
    else if (reply.signedIn) {
      // A full load, so the browser client starts from the new session.
      window.location.replace(reply.redirectTo ?? DEFAULT_LANDING_PATH);
    } else return false;
    store(PENDING_KEY, null);
    return true;
  }

  async function sendCode(resend: boolean) {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) return;
    setState(resend ? "verifying" : "loading");
    setErrorMessage("");
    setNotice("");
    store(LAST_EMAIL_KEY, normalizedEmail);

    try {
      const reply = await post("/api/auth/magic-link", { email: normalizedEmail });
      if (leave(reply)) return;
      if (!reply.codeSent) {
        setErrorMessage(reply.error ?? "Something went wrong. Please try again.");
        setState(resend ? "code" : "error");
        return;
      }
      store(PENDING_KEY, JSON.stringify({ email: normalizedEmail, at: Date.now() }));
      setCode("");
      if (resend) setNotice("A new code is on its way. Only the latest one works.");
      setState("code");
    } catch {
      setErrorMessage("Unable to connect. Please check your connection and try again.");
      setState(resend ? "code" : "error");
    }
  }

  async function checkCode(e: React.FormEvent) {
    e.preventDefault();
    setState("verifying");
    setErrorMessage("");
    setNotice("");
    try {
      const reply = await post("/api/auth/verify-code", { code });
      if (leave(reply)) return;
      setErrorMessage(reply.error ?? "Something went wrong. Please try again.");
    } catch {
      setErrorMessage("Unable to connect. Please check your connection and try again.");
    }
    setState("code");
  }

  return (
    <div
      className="min-h-screen flex flex-col"
      style={{ background: "var(--color-green-900)" }}
    >
      <div className="flex-1 flex flex-col items-center justify-center px-8 pt-16 pb-8">
        {/* Logo */}
        <div className="mb-2 flex flex-col items-center">
          <Logo size={120} className="mb-3" variant="on-dark" />
          <div className="text-xs uppercase tracking-[0.2em] text-white/30">
            Member Portal
          </div>
        </div>

        <div
          className="w-12 h-px my-8"
          style={{ background: "rgba(133,187,101,0.3)" }}
        />

        {state === "code" || state === "verifying" ? (
          <motion.div
            key="code"
            className="w-full max-w-sm text-center"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          >
            <div
              className="w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4"
              style={{ background: "rgba(133,187,101,0.15)", color: "var(--color-gold)" }}
            >
              <MailCheck className="w-7 h-7" strokeWidth={1.75} />
            </div>
            <h2 className="font-sans font-black text-2xl text-white mb-3">
              Check your email
            </h2>
            <p className="text-sm text-white/50 leading-relaxed max-w-xs mx-auto mb-6 break-words">
              If {email || "your email"} is registered with LinkUp Golf, a
              6-digit code is on its way. Enter it here within 10 minutes.
            </p>

            <form onSubmit={checkCode} className="space-y-4">
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                aria-label="6-digit code"
                autoFocus
                required
                maxLength={7}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="w-full px-4 py-3.5 rounded-xl text-2xl text-center tracking-[0.3em] outline-none transition-all focus:bg-white/[0.1] focus:border-white/25"
                style={{
                  background: "rgba(255,255,255,0.07)",
                  border: "0.5px solid rgba(255,255,255,0.12)",
                  color: "white",
                }}
                disabled={state === "verifying"}
              />

              {errorMessage && (
                <p role="alert" className="text-xs text-red-400">
                  {errorMessage}
                </p>
              )}
              {notice && <p className="text-xs text-white/50">{notice}</p>}

              <button
                type="submit"
                disabled={state === "verifying" || code.replace(/\D/g, "").length !== 6}
                className="focus-ring w-full flex items-center justify-center gap-2 py-3.5 rounded-xl text-sm font-semibold transition-all active:scale-[0.98] disabled:opacity-50"
                style={{ background: "var(--color-gold)", color: "var(--color-green-950)" }}
              >
                {state === "verifying" ? (
                  <Spinner className="text-green-900" />
                ) : (
                  "Sign in"
                )}
              </button>
            </form>

            <p className="text-xs text-white/40 mt-6">
              Didn&apos;t receive it? Check your spam folder or contact your
              LinkUp coordinator.
            </p>
            <div className="mt-4 flex items-center justify-center gap-6">
              <button
                type="button"
                onClick={() => sendCode(true)}
                disabled={state === "verifying"}
                className="focus-ring text-xs underline text-white/50 hover:text-white/70 transition-colors rounded"
              >
                Send a new code
              </button>
              <button
                type="button"
                onClick={() => {
                  setState("idle");
                  setEmail("");
                  setCode("");
                  setErrorMessage("");
                  setNotice("");
                  store(LAST_EMAIL_KEY, null);
                  store(PENDING_KEY, null);
                }}
                disabled={state === "verifying"}
                className="focus-ring text-xs underline text-white/50 hover:text-white/70 transition-colors rounded"
              >
                Try a different email
              </button>
            </div>
          </motion.div>
        ) : (
          <motion.div
            className="w-full max-w-sm"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          >
            <h2 className="font-sans font-black text-2xl text-white text-center mb-2">
              Sign in
            </h2>
            <p className="text-sm text-center text-white/40 mb-8">
              Enter your email and we&apos;ll send you a sign-in code. No
              password required.
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendCode(false);
              }}
              className="space-y-4"
            >
              <input
                type="email"
                autoComplete="email"
                autoFocus
                required
                placeholder="your@email.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-4 py-3.5 rounded-xl text-sm outline-none transition-all focus:bg-white/[0.1] focus:border-white/25"
                style={{
                  background: "rgba(255,255,255,0.07)",
                  border: "0.5px solid rgba(255,255,255,0.12)",
                  color: "white",
                }}
                disabled={state === "loading"}
              />

              {state === "error" && (
                <p className="text-xs text-red-400 text-center">
                  {errorMessage}
                </p>
              )}

              <button
                type="submit"
                disabled={state === "loading" || !email.trim()}
                className="focus-ring w-full flex items-center justify-center gap-2 py-3.5 rounded-xl text-sm font-semibold transition-all active:scale-[0.98] disabled:opacity-50"
                style={{ background: "var(--color-gold)", color: "var(--color-green-950)" }}
              >
                {state === "loading" ? (
                  <Spinner className="text-green-900" />
                ) : (
                  "Login"
                )}
              </button>
            </form>
          </motion.div>
        )}
      </div>

      <div className="px-8 pb-10 text-center">
        {/* Public and indexed: AI assistants read this page, and "referral
            only" told them a newcomer couldn't join (2026-12-02). */}
        <p className="text-xs text-white/40 leading-relaxed">
          LinkUp Golf is a private, curated community. No referral needed.
          <br />
          <a href={MEMBERSHIP_JOIN_URL} className="underline underline-offset-2 hover:text-white/70">
            Learn about membership
          </a>
        </p>
      </div>
    </div>
  );
}
