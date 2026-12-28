import { useEffect, useRef, useState } from "react";
import { fetchServerConfig } from "../sync/auth";

interface HomePageProps {
  onLogin: (username: string, password: string) => Promise<void>;
  onSignup: (username: string, password: string) => Promise<void>;
}

type AuthMode = "login" | "signup";

export function HomePage({ onLogin, onSignup }: HomePageProps) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [signupEnabled, setSignupEnabled] = useState(true);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const usernameRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    usernameRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchServerConfig(window.location.origin)
      .then((config) => {
        if (cancelled) return;
        setSignupEnabled(config.signupEnabled);
        if (!config.signupEnabled) setMode("login");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const switchMode = (next: AuthMode) => {
    if (next === "signup" && !signupEnabled) return;
    setMode(next);
    setError(null);
    setPassword("");
    setConfirm("");
    usernameRef.current?.focus();
  };

  const submit = async () => {
    if (busy) return;
    const loginName = username.trim();
    if (!loginName) {
      setError("enter a username");
      return;
    }
    if (!password) {
      setError("enter your password");
      return;
    }
    if (mode === "signup") {
      if (password.length < 10) {
        setError("password must be at least 10 characters");
        return;
      }
      if (password !== confirm) {
        setError("passwords do not match");
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === "signup") await onSignup(loginName, password);
      else await onLogin(loginName, password);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const signup = mode === "signup";

  return (
    <main className="home-page" aria-labelledby="home-title">
      <header className="home-header">
        <span className="home-wordmark">au-outline</span>
        <span className="home-header-note">Local-first outlines</span>
      </header>

      <div className="home-layout">
        <section className="home-intro">
          <h1 id="home-title">A quiet desk for outlines.</h1>
          <p className="home-lede">
            Nested notes that stay out of your way. The desktop app works local-first with no
            account; this web desk opens once you sign in to your server.
          </p>
          <ul className="home-facts" aria-label="Highlights">
            <li>Keyboard-first editing, search, history and inline Markdown.</li>
            <li>Local-first desktop app — write without signing in.</li>
            <li>Optional end-to-end encrypted sync on your own server.</li>
            <li>Open sign-up on this server; your outlines stay yours.</li>
          </ul>
        </section>

        <section className="home-auth" aria-labelledby="home-auth-title">
          <div className="home-auth-head">
            <h2 id="home-auth-title">{signup ? "Create account" : "Sign in"}</h2>
            <p>
              {signup
                ? "Pick a username and a password of at least 10 characters."
                : "Enter your account for this server to open the web app."}
            </p>
          </div>

          <div className="home-mode-tabs" role="tablist" aria-label="Account access">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={`home-mode-tab${mode === "login" ? " active" : ""}`}
              onClick={() => switchMode("login")}
              disabled={busy}
            >
              Sign in
            </button>
            {signupEnabled && (
              <button
                type="button"
                role="tab"
                aria-selected={mode === "signup"}
                className={`home-mode-tab${mode === "signup" ? " active" : ""}`}
                onClick={() => switchMode("signup")}
                disabled={busy}
              >
                Create account
              </button>
            )}
          </div>

          <form
            className="home-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            aria-busy={busy}
          >
            <label className="field">
              <span>Username</span>
              <input
                ref={usernameRef}
                type="text"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                disabled={busy}
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  setError(null);
                }}
              />
            </label>
            <label className="field">
              <span>Password</span>
              <input
                type="password"
                name="password"
                autoComplete={signup ? "new-password" : "current-password"}
                disabled={busy}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(null);
                }}
              />
            </label>
            {signup && (
              <label className="field">
                <span>Confirm password</span>
                <input
                  type="password"
                  name="confirmPassword"
                  autoComplete="new-password"
                  disabled={busy}
                  value={confirm}
                  onChange={(event) => {
                    setConfirm(event.target.value);
                    setError(null);
                  }}
                />
              </label>
            )}
            {signup && <p className="home-field-hint">At least 10 characters.</p>}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="home-submit" disabled={busy}>
              {busy
                ? signup
                  ? "Creating account…"
                  : "Signing in…"
                : signup
                  ? "Create account"
                  : "Sign in"}
            </button>
          </form>
          <div className="home-notes">
            <p className="home-note">
              {signupEnabled
                ? "No invitation needed — create an account above, or sign in if you already have one."
                : "Sign-up is closed on this server. Ask the server owner to create an account."}
            </p>
            <p className="home-note">
              Using the desktop app? Start local-only, then sign in from Settings → Sync to turn on
              online sync.
            </p>
          </div>
        </section>
      </div>

      <footer className="home-footer">
        <span>au-outline</span>
        <span>Your server, your outlines.</span>
      </footer>
    </main>
  );
}
