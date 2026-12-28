import { useEffect, useRef, useState } from "react";

interface HomePageProps {
  onLogin: (username: string, password: string) => Promise<void>;
}

export function HomePage({ onLogin }: HomePageProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const usernameRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    usernameRef.current?.focus();
  }, []);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onLogin(username.trim(), password);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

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
            <li>Your account and outlines live on this server, not a third party.</li>
          </ul>
        </section>

        <section className="home-auth" aria-labelledby="home-auth-title">
          <div className="home-auth-head">
            <h2 id="home-auth-title">Sign in</h2>
            <p>Enter your account for this server to open the web app.</p>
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
                autoComplete="current-password"
                disabled={busy}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(null);
                }}
              />
            </label>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="home-submit" disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </form>
          <div className="home-notes">
            <p className="home-note">
              Accounts are created on the server with{" "}
              <code>au-outline-sync user add &lt;name&gt;</code>.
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
