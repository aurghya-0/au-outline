package main

import (
	"bufio"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"au-outline-sync/internal/auth"
	"au-outline-sync/internal/blobs"
	"au-outline-sync/internal/config"
	"au-outline-sync/internal/server"
	"au-outline-sync/internal/store"

	"github.com/jackc/pgx/v5"
	"golang.org/x/term"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) > 0 {
		switch args[0] {
		case "healthcheck":
			return runHealthcheck(args[1:])
		case "user", "devices", "purge":
			return runCLI(args)
		}
	}
	return runServer()
}

func runHealthcheck(args []string) error {
	url := ""
	if len(args) > 0 && strings.TrimSpace(args[0]) != "" {
		url = strings.TrimSpace(args[0])
	} else if envURL := strings.TrimSpace(os.Getenv("AU_OUTLINE_HEALTH_URL")); envURL != "" {
		url = envURL
	} else {
		url = "http://127.0.0.1:8787/api/health"
	}
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Get(url)
	if err != nil {
		return fmt.Errorf("healthcheck failed: %w", err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("healthcheck failed: HTTP %d", resp.StatusCode)
	}
	return nil
}

func dataDirFromEnv() string {
	if v := strings.TrimSpace(os.Getenv("AU_OUTLINE_DATA_DIR")); v != "" {
		return v
	}
	return config.DefaultDataDir
}

func openStoreForCLI(ctx context.Context) (*store.Store, error) {
	url := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if url == "" {
		return nil, errors.New("DATABASE_URL is required")
	}
	s, err := store.Open(ctx, url)
	if err != nil {
		return nil, err
	}
	if _, err := s.Migrate(ctx); err != nil {
		s.Close()
		return nil, err
	}
	return s, nil
}

func runCLI(args []string) error {
	ctx := context.Background()
	s, err := openStoreForCLI(ctx)
	if err != nil {
		return err
	}
	defer s.Close()

	switch args[0] {
	case "user":
		return runUserCLI(ctx, s, args[1:])
	case "devices":
		return runDevicesCLI(ctx, s, args[1:])
	case "purge":
		outlines, removed, err := store.PurgeExpired(ctx, s, blobs.New(dataDirFromEnv()), time.Now())
		if err != nil {
			return err
		}
		fmt.Printf("purged %d outline(s), %d blob(s)\n", outlines, removed)
		return nil
	}
	return fmt.Errorf("unknown command: %s", args[0])
}

func readPassword(label string) (string, error) {
	fd := int(os.Stdin.Fd())
	if term.IsTerminal(fd) {
		fmt.Fprint(os.Stderr, label)
		pw, err := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return "", err
		}
		return string(pw), nil
	}
	line, err := bufio.NewReader(os.Stdin).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	return strings.TrimRight(line, "\r\n"), nil
}

func passwordArg(args []string, index int, label string) (string, error) {
	if len(args) > index && args[index] != "" {
		return args[index], nil
	}
	return readPassword(label)
}

func runUserCLI(ctx context.Context, s *store.Store, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: au-outline-sync user <add|passwd|list|role|disable|enable> ...")
	}
	action := args[0]
	switch action {
	case "add":
		if len(args) < 2 {
			return errors.New("usage: au-outline-sync user add <name> [password]")
		}
		username, err := auth.ValidateUsername(args[1])
		if err != nil {
			return err
		}
		password, err := passwordArg(args, 2, "Password: ")
		if err != nil {
			return err
		}
		if err := auth.ValidatePassword(password); err != nil {
			return err
		}
		hash, err := auth.HashPassword(password)
		if err != nil {
			return err
		}
		id, err := auth.RandomID("usr_", 12)
		if err != nil {
			return err
		}
		_, err = s.Pool.Exec(ctx,
			"INSERT INTO users (id, username, password_hash, created_at) VALUES ($1, $2, $3, $4)",
			id, username, hash, time.Now().UnixMilli())
		if err != nil {
			if store.IsUniqueViolation(err) {
				return fmt.Errorf("username already exists: %s", username)
			}
			return err
		}
		fmt.Printf("created user %s (%s)\n", username, id)
		return nil
	case "role":
		if len(args) < 3 {
			return errors.New("usage: au-outline-sync user role <name> <user|admin|superadmin>")
		}
		username, err := auth.ValidateUsername(args[1])
		if err != nil {
			return err
		}
		role := auth.NormalizeRole(args[2])
		if !auth.ValidRole(role) {
			return errors.New("role must be user, admin or superadmin")
		}
		var oldRole string
		err = s.Pool.QueryRow(ctx, "UPDATE users SET role = $1 WHERE username = $2 RETURNING role", role, username).Scan(&oldRole)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return errors.New("user not found")
			}
			return err
		}
		fmt.Printf("set role for %s to %s\n", username, role)
		return nil
	case "passwd":
		if len(args) < 2 {
			return errors.New("usage: au-outline-sync user passwd <name> [password]")
		}
		username, err := auth.ValidateUsername(args[1])
		if err != nil {
			return err
		}
		password, err := passwordArg(args, 2, "New password: ")
		if err != nil {
			return err
		}
		if err := auth.ValidatePassword(password); err != nil {
			return err
		}
		hash, err := auth.HashPassword(password)
		if err != nil {
			return err
		}
		now := time.Now().UnixMilli()
		err = s.Tx(ctx, func(tx pgx.Tx) error {
			var id string
			err := tx.QueryRow(ctx, "UPDATE users SET password_hash = $1 WHERE username = $2 RETURNING id", hash, username).Scan(&id)
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return errors.New("user not found")
				}
				return err
			}
			if _, err := tx.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1", id); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, "UPDATE devices SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL", now, id)
			return err
		})
		if err != nil {
			return err
		}
		fmt.Printf("updated password for %s\n", username)
		return nil
	case "list":
		rows, err := s.Pool.Query(ctx, "SELECT id, username, role, disabled_at FROM users ORDER BY username")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, username, role string
			var disabled sql.NullInt64
			if err := rows.Scan(&id, &username, &role, &disabled); err != nil {
				return err
			}
			status := ""
			if disabled.Valid {
				status = "\tdisabled"
			}
			fmt.Printf("%s\t%s\t%s%s\n", id, username, role, status)
		}
		return rows.Err()
	case "disable", "enable":
		if len(args) < 2 {
			return fmt.Errorf("usage: au-outline-sync user %s <name>", action)
		}
		username, err := auth.ValidateUsername(args[1])
		if err != nil {
			return err
		}
		var rowsAffected int64
		if action == "disable" {
			now := time.Now().UnixMilli()
			err = s.Tx(ctx, func(tx pgx.Tx) error {
				var id string
				err := tx.QueryRow(ctx, "UPDATE users SET disabled_at = COALESCE(disabled_at, $1) WHERE username = $2 RETURNING id", now, username).Scan(&id)
				if errors.Is(err, pgx.ErrNoRows) {
					return nil
				}
				if err != nil {
					return err
				}
				rowsAffected = 1
				if _, err := tx.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1", id); err != nil {
					return err
				}
				_, err = tx.Exec(ctx, "UPDATE devices SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL", now, id)
				return err
			})
			if err != nil {
				return err
			}
		} else {
			t, err := s.Pool.Exec(ctx, "UPDATE users SET disabled_at = NULL WHERE username = $1", username)
			if err != nil {
				return err
			}
			rowsAffected = t.RowsAffected()
		}
		if rowsAffected == 0 {
			return errors.New("user not found")
		}
		fmt.Printf("%sd user %s\n", action, username)
		return nil
	default:
		return errors.New("usage: au-outline-sync user <add|passwd|list|role|disable|enable> ...")
	}
}

func runDevicesCLI(ctx context.Context, s *store.Store, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: au-outline-sync devices <list|revoke> ...")
	}
	switch args[0] {
	case "list":
		if len(args) < 2 {
			return errors.New("usage: au-outline-sync devices list <username>")
		}
		username, err := auth.ValidateUsername(args[1])
		if err != nil {
			return err
		}
		var userID string
		err = s.Pool.QueryRow(ctx, "SELECT id FROM users WHERE username = $1", username).Scan(&userID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return errors.New("user not found")
			}
			return err
		}
		rows, err := s.Pool.Query(ctx, `SELECT id, name, created_at, last_seen_at, revoked_at
			FROM devices WHERE user_id = $1 ORDER BY created_at DESC, id ASC`, userID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, name string
			var createdAt int64
			var lastSeen, revoked sql.NullInt64
			if err := rows.Scan(&id, &name, &createdAt, &lastSeen, &revoked); err != nil {
				return err
			}
			line := fmt.Sprintf("%s\t%s\tcreated=%s", id, name, time.UnixMilli(createdAt).UTC().Format(time.RFC3339))
			if lastSeen.Valid {
				line += fmt.Sprintf("\tlastSeen=%s", time.UnixMilli(lastSeen.Int64).UTC().Format(time.RFC3339))
			}
			if revoked.Valid {
				line += fmt.Sprintf("\trevoked=%s", time.UnixMilli(revoked.Int64).UTC().Format(time.RFC3339))
			}
			fmt.Println(line)
		}
		return rows.Err()
	case "revoke":
		if len(args) < 2 {
			return errors.New("usage: au-outline-sync devices revoke <deviceId>")
		}
		id := args[1]
		tag, err := s.Pool.Exec(ctx,
			"UPDATE devices SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL", time.Now().UnixMilli(), id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return errors.New("device not found")
		}
		fmt.Printf("revoked device %s\n", id)
		return nil
	default:
		return errors.New("usage: au-outline-sync devices <list|revoke> ...")
	}
}

func runServer() error {
	cfg, err := config.FromEnv()
	if err != nil {
		return err
	}
	if cfg.DatabaseURL == "" {
		return errors.New("DATABASE_URL is required")
	}
	ctx := context.Background()
	s, err := store.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer s.Close()
	if _, err := s.Migrate(ctx); err != nil {
		return err
	}
	b := blobs.New(cfg.DataDir)
	app := server.New(s, b, cfg)
	if cfg.TestMode {
		if err := app.EnsureTestUser(ctx); err != nil {
			return err
		}
	}

	httpServer := &http.Server{
		Addr:              cfg.Listen,
		Handler:           app,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	sigCtx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	purgeCtx, cancelPurge := context.WithCancel(context.Background())
	defer cancelPurge()
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-purgeCtx.Done():
				return
			case <-ticker.C:
				pctx, cancel := context.WithTimeout(purgeCtx, 30*time.Second)
				outlines, removed, err := store.PurgeExpired(pctx, s, b, time.Now())
				cancel()
				if err != nil {
					if purgeCtx.Err() == nil {
						log.Printf("[purge] %v", err)
					}
				} else if outlines > 0 || removed > 0 {
					log.Printf("[purge] purged %d outline(s), %d blob(s)", outlines, removed)
				}
			}
		}
	}()

	errCh := make(chan error, 1)
	go func() {
		var serveErr error
		if cfg.TLSCert != "" {
			serveErr = httpServer.ListenAndServeTLS(cfg.TLSCert, cfg.TLSKey)
		} else {
			serveErr = httpServer.ListenAndServe()
		}
		errCh <- serveErr
	}()
	scheme := "http"
	if cfg.TLSCert != "" {
		scheme = "https"
	}
	log.Printf("au-outline sync server listening on %s://%s", scheme, cfg.Listen)

	select {
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	case <-sigCtx.Done():
	}
	cancelPurge()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		_ = httpServer.Close()
		return err
	}
	select {
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-time.After(5 * time.Second):
	}
	return nil
}
