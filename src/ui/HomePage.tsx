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
        <nav className="home-nav" aria-label="Home sections">
          <a href="#desk">The page</a>
          <a href="#features">Features</a>
          <a href="#sync">Sync</a>
          <a href="#self-host">Self-host</a>
        </nav>
        <div className="home-header-right">
          <span className="home-header-note">Local-first outlines</span>
          <a className="home-header-link" href="#account">
            Account
          </a>
        </div>
      </header>

      <div className="home-layout" id="account">
        <section className="home-intro">
          <h1 id="home-title">A quiet desk for outlines.</h1>
          <p className="home-lede">
            Nested notes that stay out of your way. The desktop app works local-first with no
            account; this web desk opens once you sign in to your server.
          </p>
          <ul className="home-facts" aria-label="Highlights">
            <li>Keyboard-first editing, search, history and inline Markdown.</li>
            <li>Local-first desktop and web apps — write without signing in.</li>
            <li>Instant sync when online, with offline merges and recovery history.</li>
            <li>Self-hosted on your own server; optional end-to-end encryption.</li>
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

      <div className="home-sections">
        <section className="home-section home-shots" id="desk" aria-labelledby="home-desk-title">
          <div className="home-section-head">
            <h2 id="home-desk-title">The page itself.</h2>
            <p className="home-section-lede">
              A ruled writing surface with an index rail, inline tasks, tags and math — not a
              dashboard. Here is the desktop and mobile web app with a real outline open.
            </p>
          </div>
          <div className="home-shot-grid">
            <figure className="home-shot home-shot-main">
              <img
                src="/screenshots/desk-light.png"
                alt="au-outline desktop web app showing an outline with nested tasks, tags, math and the outline index"
                width={1440}
                height={900}
                loading="lazy"
              />
              <figcaption>
                <span>Desktop · light</span>
                <span>Ruled page, index rail and inline tasks</span>
              </figcaption>
            </figure>
            <div className="home-shot-row">
              <figure className="home-shot">
                <img
                  src="/screenshots/desk-dark.png"
                  alt="au-outline desktop web app in dark mode showing the same ruled-page outline"
                  width={1440}
                  height={900}
                  loading="lazy"
                />
                <figcaption>
                  <span>Desktop · dark</span>
                  <span>The same desk after dark</span>
                </figcaption>
              </figure>
              <figure className="home-shot home-shot-mobile">
                <img
                  src="/screenshots/desk-mobile.png"
                  alt="au-outline mobile web app showing an outline with the compact toolbar and touch editing bar"
                  width={390}
                  height={844}
                  loading="lazy"
                />
                <figcaption>
                  <span>Mobile · light</span>
                  <span>Compact header, metadata badges and touch edit bar</span>
                </figcaption>
              </figure>
            </div>
          </div>
        </section>

        <section className="home-section" id="features" aria-labelledby="home-features-title">
          <div className="home-section-head">
            <h2 id="home-features-title">Write first. Sync second.</h2>
            <p className="home-section-lede">
              An outline editor built for long stretches at the keyboard: local-first storage,
              instant rows, and tools that stay out of the way until you reach for them.
            </p>
          </div>
          <div className="home-columns">
            <article className="home-feature">
              <span className="home-feature-label">Fast by construction</span>
              <h3>Designed for 100k rows</h3>
              <p>
                Virtualized rows, an incremental row cache and Loro CRDT updates keep typing and
                opening large outlines immediate. Nothing waits on the network while you write.
              </p>
            </article>
            <article className="home-feature">
              <span className="home-feature-label">Outline-native tools</span>
              <h3>Everything in the page</h3>
              <p>
                Nested bullets, Markdown checkboxes, clickable tags, mirrors and backlinks,
                inline math, full-text search, history checkpoints and deep-link node pages.
              </p>
            </article>
            <article className="home-feature">
              <span className="home-feature-label">Your own server</span>
              <h3>Keep the desk yours</h3>
              <p>
                Run the Go + Postgres server on a small VPS, choose open or closed sign-up, and
                opt into end-to-end encryption before syncing sensitive outlines.
              </p>
            </article>
          </div>
        </section>

        <section className="home-section" id="sync" aria-labelledby="home-sync-title">
          <div className="home-section-head">
            <h2 id="home-sync-title">Your desk, everywhere.</h2>
            <p className="home-section-lede">
              The desktop and web clients share one sync protocol. When both are online, changes
              land on the other screen as you finish typing; when you are offline, edits wait
              locally and merge cleanly when the connection returns.
            </p>
          </div>
          <dl className="home-sync-facts">
            <div className="home-sync-fact">
              <dt>Online</dt>
              <dd>
                Local edits upload after a short pause and the other clients wake through the
                server’s long-poll cursor feed, so the same list is on both screens.
              </dd>
            </div>
            <div className="home-sync-fact">
              <dt>Offline</dt>
              <dd>
                Outlines stay fully editable on this device. Pending changes remain queued and
                retry automatically when the server is reachable again.
              </dd>
            </div>
            <div className="home-sync-fact">
              <dt>Concurrent edits</dt>
              <dd>
                CRDT operations merge instead of overwriting each other. If you edited offline
                while another device saved online, both sides converge and a “Before merging
                remote changes” checkpoint is kept in History so either version can be previewed
                and restored.
              </dd>
            </div>
            <div className="home-sync-fact">
              <dt>Encryption</dt>
              <dd>
                Optional end-to-end encryption wraps sync blobs on the client before they leave
                this device; the server stores ciphertext, sizes and cursors only.
              </dd>
            </div>
          </dl>
        </section>

        <section className="home-section" id="self-host" aria-labelledby="home-host-title">
          <div className="home-host-grid">
            <div className="home-section-head">
              <h2 id="home-host-title">Self-host in one command.</h2>
              <p className="home-section-lede">
                Bring your own Linux VPS and domain. The deploy script downloads the prebuilt
                server binary, sets up PostgreSQL and Caddy with HTTPS, and keeps other sites on
                the same server untouched.
              </p>
              <pre className="home-code" aria-label="Deploy command">
                <code>sudo bash deploy/deploy.sh notes.example.com</code>
              </pre>
            </div>
            <ul className="home-host-list" aria-label="Server capabilities">
              <li>Web app, API and admin insights served from one origin</li>
              <li>Open sign-up or closed accounts; superadmin roles and storage quotas</li>
              <li>Postgres metadata, filesystem blobs, snapshots and tombstones</li>
              <li>Prebuilt Linux binaries for amd64 and arm64 — no build on the VPS</li>
              <li>Existing Caddy domains preserved; public HTTPS via automatic Caddy certs</li>
            </ul>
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
