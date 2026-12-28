package server

import (
	"errors"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

const contentSecurityPolicy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"

var (
	errBadStaticPath = errors.New("invalid static path")
	hashedAssetRE    = regexp.MustCompile(`-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$`)
)

var mimeTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".htm":         "text/html; charset=utf-8",
	".js":          "text/javascript; charset=utf-8",
	".mjs":         "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".json":        "application/json; charset=utf-8",
	".map":         "application/json; charset=utf-8",
	".svg":         "image/svg+xml",
	".png":         "image/png",
	".jpg":         "image/jpeg",
	".jpeg":        "image/jpeg",
	".gif":         "image/gif",
	".webp":        "image/webp",
	".ico":         "image/x-icon",
	".wasm":        "application/wasm",
	".woff2":       "font/woff2",
	".woff":        "font/woff",
	".ttf":         "font/ttf",
	".otf":         "font/otf",
	".txt":         "text/plain; charset=utf-8",
	".webmanifest": "application/manifest+json",
}

func mimeTypeFor(name string) string {
	if mt, ok := mimeTypes[strings.ToLower(path.Ext(name))]; ok {
		return mt
	}
	return "application/octet-stream"
}

// resolveStaticPath maps a decoded URL path to a file inside root, rejecting traversal.
func resolveStaticPath(root, urlPath string) (fullPath, relPath string, err error) {
	if strings.ContainsAny(urlPath, "\\\x00:") {
		return "", "", errBadStaticPath
	}
	for _, seg := range strings.Split(urlPath, "/") {
		if seg == ".." {
			return "", "", errBadStaticPath
		}
	}
	cleaned := path.Clean("/" + urlPath)
	rel := strings.TrimPrefix(cleaned, "/")
	if rel == "" || rel == "." {
		rel = "index.html"
	}
	rootAbs, err := filepath.Abs(root)
	if err != nil {
		return "", "", err
	}
	fullAbs, err := filepath.Abs(filepath.Join(rootAbs, filepath.FromSlash(rel)))
	if err != nil {
		return "", "", err
	}
	check, err := filepath.Rel(rootAbs, fullAbs)
	if err != nil || check == ".." || strings.HasPrefix(check, ".."+string(filepath.Separator)) || filepath.IsAbs(check) {
		return "", "", errBadStaticPath
	}
	return fullAbs, rel, nil
}

func isHashedAsset(rel string) bool {
	rel = strings.TrimPrefix(rel, "/")
	if strings.HasPrefix(rel, "assets/") {
		return true
	}
	return hashedAssetRE.MatchString(rel)
}

func (a *App) serveStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	root := a.Config.WebDir
	full, rel, err := resolveStaticPath(root, r.URL.Path)
	if err != nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	info, statErr := os.Stat(full)
	missing := statErr != nil || info.IsDir()
	if missing {
		if path.Ext(rel) != "" {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		// SPA fallback for extensionless routes.
		fallbackRel := "index.html"
		full, rel, err = resolveStaticPath(root, "/"+fallbackRel)
		if err != nil {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		info, statErr = os.Stat(full)
		if statErr != nil || info.IsDir() {
			writeError(w, http.StatusNotFound, "Web bundle not found")
			return
		}
	}
	f, err := os.Open(full)
	if err != nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	defer f.Close()
	h := w.Header()
	h.Set("Content-Type", mimeTypeFor(rel))
	h.Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	if strings.EqualFold(path.Ext(rel), ".html") {
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		h.Set("Cache-Control", "no-cache")
	} else if isHashedAsset(rel) {
		h.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		h.Set("Cache-Control", "no-cache")
	}
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	buf := make([]byte, 64*1024)
	_, _ = io.CopyBuffer(w, f, buf)
}
