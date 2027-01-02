package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
)

const (
	hostName           = "com.sessionsync.host"
	hostVersion        = "0.4.0"
	defaultFirefoxID   = "sessionsync@sessionsync.app"
	maxFileBytes       = 64 * 1024 * 1024 // 64 MB
	chunkCharLimit     = 650000           // Safely under 1 MB Native Messaging limit
	maxBackupScanFiles = 500
)

var (
	chromiumFileRe = regexp.MustCompile(`^(Session|Tabs)_\d+$`)
	firefoxFileRe  = regexp.MustCompile(`(?i)^(sessionstore|recovery|previous|upgrade).*\.jsonlz4$|^recovery\.baklz4$|^sessionstore\.js$|^places\.sqlite$`)
	chromeIDRe     = regexp.MustCompile(`^[a-p]{32}$`)
	safariFiles    = map[string]bool{
		"LastSession.plist":        true,
		"RecentlyClosedTabs.plist": true,
		"CloudTabs.db":             true,
		"SafariTabs.db":            true,
		"History.db":               true,
	}
	envPlaceholderRe = regexp.MustCompile(`%([A-Za-z_][A-Za-z0-9_]*)%`)
)

func expandUserPath(rawPath, homeDir string, getenv func(string) string) string {
	out := strings.TrimSpace(rawPath)
	if out == "" {
		return ""
	}
	if getenv == nil {
		getenv = func(string) string { return "" }
	}
	switch {
	case out == "~" || out == "$HOME":
		out = homeDir
	case strings.HasPrefix(out, "~/") || strings.HasPrefix(out, `~\`):
		out = filepath.Join(homeDir, out[2:])
	case strings.HasPrefix(out, "$HOME/") || strings.HasPrefix(out, `$HOME\`):
		out = filepath.Join(homeDir, out[6:])
	}
	out = envPlaceholderRe.ReplaceAllStringFunc(out, func(m string) string {
		name := m[1 : len(m)-1]
		if v := getenv(name); v != "" {
			return v
		}
		if v := getenv(strings.ToUpper(name)); v != "" {
			return v
		}
		return m
	})
	return out
}

func isAllowedSessionFilename(name string) bool {
	if name == "" {
		return false
	}
	return chromiumFileRe.MatchString(name) ||
		firefoxFileRe.MatchString(name) ||
		safariFiles[name] ||
		name == "History"
}

// hasValidSessionMagic verifies that raw bytes match an expected browser session or SQLite header
// so a non-browser plaintext file sharing an allowed basename (such as "History") is never returned.
func hasValidSessionMagic(baseName string, raw []byte) bool {
	if bytes.HasPrefix(raw, []byte("mozLz40\x00")) ||
		bytes.HasPrefix(raw, []byte("SNSS")) ||
		bytes.HasPrefix(raw, []byte("SQLite format 3\x00")) ||
		bytes.HasPrefix(raw, []byte("bplist00")) {
		return true
	}
	headLen := len(raw)
	if headLen > 512 {
		headLen = 512
	}
	trimmed := bytes.TrimSpace(raw[:headLen])
	if bytes.HasPrefix(trimmed, []byte("<plist")) ||
		(bytes.HasPrefix(trimmed, []byte("<?xml")) && bytes.Contains(trimmed, []byte("<plist"))) {
		return true
	}
	if strings.EqualFold(baseName, "sessionstore.js") &&
		(bytes.HasPrefix(trimmed, []byte("{")) || bytes.HasPrefix(trimmed, []byte("["))) {
		return true
	}
	return false
}

type BrowserRoot struct {
	Browser string
	Engine  string
	Dir     string
}

type DiscoveredFile struct {
	ID      string `json:"id"`
	Browser string `json:"browser"`
	Engine  string `json:"engine"`
	Profile string `json:"profile"`
	Name    string `json:"name"`
	Path    string `json:"path"`
	Format  string `json:"format"`
	Size    int64  `json:"size"`
	Mtime   int64  `json:"mtime"`
}

type NativeRequest struct {
	ID         any    `json:"id"`
	Type       string `json:"type"`
	Path       string `json:"path"`
	SourceName string `json:"sourceName"`
	CustomDir  string `json:"customDir"`
}

func nodePlatformName(goos string) string {
	if goos == "windows" {
		return "win32"
	}
	return goos
}

func getBrowserRoots(goos, homeDir string, getenv func(string) string) []BrowserRoot {
	if getenv == nil {
		getenv = func(string) string { return "" }
	}
	var roots []BrowserRoot
	switch goos {
	case "darwin":
		appSupport := filepath.Join(homeDir, "Library", "Application Support")
		roots = append(roots,
			BrowserRoot{"Google Chrome", "chromium", filepath.Join(appSupport, "Google", "Chrome")},
			BrowserRoot{"Google Chrome Beta", "chromium", filepath.Join(appSupport, "Google", "Chrome Beta")},
			BrowserRoot{"Google Chrome Canary", "chromium", filepath.Join(appSupport, "Google", "Chrome Canary")},
			BrowserRoot{"Chromium", "chromium", filepath.Join(appSupport, "Chromium")},
			BrowserRoot{"Brave", "chromium", filepath.Join(appSupport, "BraveSoftware", "Brave-Browser")},
			BrowserRoot{"Microsoft Edge", "chromium", filepath.Join(appSupport, "Microsoft Edge")},
			BrowserRoot{"Arc", "chromium", filepath.Join(appSupport, "Arc", "User Data")},
			BrowserRoot{"Vivaldi", "chromium", filepath.Join(appSupport, "Vivaldi")},
			BrowserRoot{"Firefox", "firefox", filepath.Join(appSupport, "Firefox", "Profiles")},
			BrowserRoot{"Safari", "safari", filepath.Join(homeDir, "Library", "Containers", "com.apple.Safari", "Data", "Library", "Safari")},
			BrowserRoot{"Safari", "safari", filepath.Join(homeDir, "Library", "Safari")},
			BrowserRoot{"Zen Browser", "firefox", filepath.Join(appSupport, "zen", "Profiles")},
			BrowserRoot{"LibreWolf", "firefox", filepath.Join(appSupport, "librewolf", "Profiles")},
		)
	case "linux":
		configDir := getenv("XDG_CONFIG_HOME")
		if configDir == "" {
			configDir = filepath.Join(homeDir, ".config")
		}
		roots = append(roots,
			BrowserRoot{"Google Chrome", "chromium", filepath.Join(configDir, "google-chrome")},
			BrowserRoot{"Google Chrome Beta", "chromium", filepath.Join(configDir, "google-chrome-beta")},
			BrowserRoot{"Chromium", "chromium", filepath.Join(configDir, "chromium")},
			BrowserRoot{"Brave", "chromium", filepath.Join(configDir, "BraveSoftware", "Brave-Browser")},
			BrowserRoot{"Microsoft Edge", "chromium", filepath.Join(configDir, "microsoft-edge")},
			BrowserRoot{"Vivaldi", "chromium", filepath.Join(configDir, "vivaldi")},
			BrowserRoot{"Firefox", "firefox", filepath.Join(homeDir, ".mozilla", "firefox")},
			BrowserRoot{"Firefox (Snap)", "firefox", filepath.Join(homeDir, "snap", "firefox", "common", ".mozilla", "firefox")},
			BrowserRoot{"Firefox (Flatpak)", "firefox", filepath.Join(homeDir, ".var", "app", "org.mozilla.firefox", ".mozilla", "firefox")},
			BrowserRoot{"Zen Browser", "firefox", filepath.Join(homeDir, ".zen")},
			BrowserRoot{"Zen Browser (Flatpak)", "firefox", filepath.Join(homeDir, ".var", "app", "app.zen_browser.zen", ".zen")},
			BrowserRoot{"LibreWolf", "firefox", filepath.Join(homeDir, ".librewolf")},
		)
	case "windows":
		localAppData := getenv("LOCALAPPDATA")
		if localAppData == "" {
			localAppData = filepath.Join(homeDir, "AppData", "Local")
		}
		appData := getenv("APPDATA")
		if appData == "" {
			appData = filepath.Join(homeDir, "AppData", "Roaming")
		}
		roots = append(roots,
			BrowserRoot{"Google Chrome", "chromium", filepath.Join(localAppData, "Google", "Chrome", "User Data")},
			BrowserRoot{"Google Chrome Beta", "chromium", filepath.Join(localAppData, "Google", "Chrome Beta", "User Data")},
			BrowserRoot{"Chromium", "chromium", filepath.Join(localAppData, "Chromium", "User Data")},
			BrowserRoot{"Brave", "chromium", filepath.Join(localAppData, "BraveSoftware", "Brave-Browser", "User Data")},
			BrowserRoot{"Microsoft Edge", "chromium", filepath.Join(localAppData, "Microsoft", "Edge", "User Data")},
			BrowserRoot{"Vivaldi", "chromium", filepath.Join(localAppData, "Vivaldi", "User Data")},
			BrowserRoot{"Firefox", "firefox", filepath.Join(appData, "Mozilla", "Firefox", "Profiles")},
			BrowserRoot{"Zen Browser", "firefox", filepath.Join(appData, "zen", "Profiles")},
			BrowserRoot{"LibreWolf", "firefox", filepath.Join(appData, "librewolf", "Profiles")},
		)
	}
	return roots
}

func classifyFormat(name string) string {
	lower := strings.ToLower(name)
	switch {
	case strings.HasSuffix(lower, ".jsonlz4") || strings.HasSuffix(lower, ".baklz4"):
		return "mozlz4"
	case strings.HasPrefix(name, "Session_"):
		return "snss-session"
	case strings.HasPrefix(name, "Tabs_"):
		return "snss-tabs"
	case strings.HasSuffix(lower, ".plist"):
		return "safari-plist"
	case name == "CloudTabs.db":
		return "safari-cloudtabs"
	case name == "SafariTabs.db":
		return "safari-tabsdb"
	case name == "History.db":
		return "safari-history"
	case name == "History":
		return "chrome-history"
	case lower == "places.sqlite":
		return "firefox-places"
	case strings.HasSuffix(lower, ".js") || strings.HasSuffix(lower, ".json"):
		return "json"
	default:
		return "unknown"
	}
}

func readChromiumProfileName(profileDir, fallback string) string {
	data, err := os.ReadFile(filepath.Join(profileDir, "Preferences"))
	if err != nil {
		return fallback
	}
	var parsed struct {
		Profile struct {
			Name string `json:"name"`
		} `json:"profile"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil {
		return fallback
	}
	name := strings.TrimSpace(parsed.Profile.Name)
	if name != "" && name != fallback {
		return fmt.Sprintf("%s (%s)", name, fallback)
	}
	return fallback
}

func scanChromiumRoot(root BrowserRoot) []DiscoveredFile {
	var out []DiscoveredFile
	entries, err := os.ReadDir(root.Dir)
	if err != nil {
		return out
	}

	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		profileDir := filepath.Join(root.Dir, entry.Name())
		sessionsDir := filepath.Join(profileDir, "Sessions")
		sessionEntries, _ := os.ReadDir(sessionsDir)
		historyPath := filepath.Join(profileDir, "History")
		histInfo, histErr := os.Stat(historyPath)
		hasHistory := histErr == nil && !histInfo.IsDir() && histInfo.Size() > 0

		if len(sessionEntries) == 0 && !hasHistory {
			continue
		}

		profileLabel := readChromiumProfileName(profileDir, entry.Name())
		for _, f := range sessionEntries {
			if f.IsDir() || !chromiumFileRe.MatchString(f.Name()) {
				continue
			}
			full := filepath.Join(sessionsDir, f.Name())
			info, err := os.Stat(full)
			if err != nil || info.IsDir() || info.Size() == 0 {
				continue
			}
			out = append(out, DiscoveredFile{
				ID:      full,
				Browser: root.Browser,
				Engine:  "chromium",
				Profile: profileLabel,
				Name:    f.Name(),
				Path:    full,
				Format:  classifyFormat(f.Name()),
				Size:    info.Size(),
				Mtime:   info.ModTime().UnixMilli(),
			})
		}

		if hasHistory {
			out = append(out, DiscoveredFile{
				ID:      historyPath,
				Browser: root.Browser,
				Engine:  "chromium",
				Profile: profileLabel,
				Name:    "History (fallback)",
				Path:    historyPath,
				Format:  "chrome-history",
				Size:    histInfo.Size(),
				Mtime:   histInfo.ModTime().UnixMilli(),
			})
		}
	}
	return out
}

func scanFirefoxRoot(root BrowserRoot) []DiscoveredFile {
	var out []DiscoveredFile
	entries, err := os.ReadDir(root.Dir)
	if err != nil {
		return out
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		profileDir := filepath.Join(root.Dir, entry.Name())
		dirs := []string{profileDir, filepath.Join(profileDir, "sessionstore-backups")}
		for _, d := range dirs {
			files, err := os.ReadDir(d)
			if err != nil {
				continue
			}
			for _, f := range files {
				if f.IsDir() || !firefoxFileRe.MatchString(f.Name()) {
					continue
				}
				full := filepath.Join(d, f.Name())
				info, err := os.Stat(full)
				if err != nil || info.IsDir() || info.Size() == 0 {
					continue
				}
				displayName := f.Name()
				if strings.HasSuffix(d, "sessionstore-backups") {
					displayName = "sessionstore-backups/" + f.Name()
				}
				out = append(out, DiscoveredFile{
					ID:      full,
					Browser: root.Browser,
					Engine:  "firefox",
					Profile: entry.Name(),
					Name:    displayName,
					Path:    full,
					Format:  classifyFormat(f.Name()),
					Size:    info.Size(),
					Mtime:   info.ModTime().UnixMilli(),
				})
			}
		}
	}
	return out
}

func scanSafariRoot(root BrowserRoot) []DiscoveredFile {
	var out []DiscoveredFile
	entries, err := os.ReadDir(root.Dir)
	if err != nil {
		return out
	}
	for _, f := range entries {
		if f.IsDir() || !safariFiles[f.Name()] {
			continue
		}
		full := filepath.Join(root.Dir, f.Name())
		info, err := os.Stat(full)
		if err != nil || info.IsDir() || info.Size() == 0 {
			continue
		}
		profile := "Default"
		displayName := f.Name()
		switch f.Name() {
		case "CloudTabs.db":
			profile = "iCloud Tabs"
		case "SafariTabs.db":
			profile = "Tab Groups"
		case "History.db":
			profile = "History"
			displayName = "History.db (fallback)"
		}
		out = append(out, DiscoveredFile{
			ID:      full,
			Browser: root.Browser,
			Engine:  "safari",
			Profile: profile,
			Name:    displayName,
			Path:    full,
			Format:  classifyFormat(f.Name()),
			Size:    info.Size(),
			Mtime:   info.ModTime().UnixMilli(),
		})
	}
	return out
}

func scanBackupDirectory(rootDir string, maxDepth int) []DiscoveredFile {
	var out []DiscoveredFile
	visitedDirs := make(map[string]bool)
	var walk func(dir string, depth int)
	walk = func(dir string, depth int) {
		if depth > maxDepth || len(out) >= maxBackupScanFiles {
			return
		}
		realDir, err := filepath.EvalSymlinks(dir)
		if err != nil {
			return
		}
		if visitedDirs[realDir] {
			return
		}
		visitedDirs[realDir] = true

		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, e := range entries {
			if len(out) >= maxBackupScanFiles {
				return
			}
			full := filepath.Join(dir, e.Name())
			if e.IsDir() {
				if e.Name() == "node_modules" || e.Name() == ".git" || e.Name() == "Cache" {
					continue
				}
				walk(full, depth+1)
				continue
			}
			if isAllowedSessionFilename(e.Name()) {
				info, err := os.Stat(full)
				if err != nil || info.Size() == 0 {
					continue
				}
				rel, _ := filepath.Rel(rootDir, full)
				profile := filepath.Dir(rel)
				if profile == "." {
					profile = filepath.Base(rootDir)
				}
				format := classifyFormat(e.Name())
				engine := "chromium"
				if strings.HasPrefix(format, "safari") {
					engine = "safari"
				} else if format == "mozlz4" || format == "firefox-places" {
					engine = "firefox"
				}
				out = append(out, DiscoveredFile{
					ID:      full,
					Browser: "Backup Folder",
					Engine:  engine,
					Profile: profile,
					Name:    e.Name(),
					Path:    full,
					Format:  format,
					Size:    info.Size(),
					Mtime:   info.ModTime().UnixMilli(),
				})
			}
		}
	}
	walk(rootDir, 0)
	return out
}

func scanProfiles(goos, homeDir, customDir string, getenv func(string) string) []DiscoveredFile {
	var found []DiscoveredFile
	for _, root := range getBrowserRoots(goos, homeDir, getenv) {
		switch root.Engine {
		case "chromium":
			found = append(found, scanChromiumRoot(root)...)
		case "firefox":
			found = append(found, scanFirefoxRoot(root)...)
		case "safari":
			found = append(found, scanSafariRoot(root)...)
		}
	}
	if expandedCustom := expandUserPath(customDir, homeDir, getenv); expandedCustom != "" {
		found = append(found, scanBackupDirectory(expandedCustom, 5)...)
	}

	seen := make(map[string]bool, len(found))
	deduped := make([]DiscoveredFile, 0, len(found))
	for _, item := range found {
		abs, err := filepath.Abs(item.Path)
		if err != nil {
			abs = item.Path
		}
		if seen[abs] {
			continue
		}
		seen[abs] = true
		item.ID = abs
		item.Path = abs
		deduped = append(deduped, item)
	}

	sort.Slice(deduped, func(i, j int) bool {
		return deduped[i].Mtime > deduped[j].Mtime
	})
	return deduped
}

func handleRequest(req NativeRequest, goos, homeDir string, getenv func(string) string) []map[string]any {
	switch req.Type {
	case "ping":
		return []map[string]any{{
			"id":       req.ID,
			"ok":       true,
			"name":     hostName,
			"version":  hostVersion,
			"platform": nodePlatformName(goos),
			"runtime":  "go",
		}}
	case "scan":
		files := scanProfiles(goos, homeDir, req.CustomDir, getenv)
		return []map[string]any{{
			"id":       req.ID,
			"ok":       true,
			"platform": nodePlatformName(goos),
			"files":    files,
		}}
	case "read_file":
		expandedReq := expandUserPath(req.Path, homeDir, getenv)
		if expandedReq == "" {
			return []map[string]any{{"id": req.ID, "ok": false, "error": "Missing file path."}}
		}
		absReq, err := filepath.Abs(expandedReq)
		if err != nil {
			return []map[string]any{{"id": req.ID, "ok": false, "error": err.Error()}}
		}
		resolved, err := filepath.EvalSymlinks(absReq)
		if err != nil {
			return []map[string]any{{"id": req.ID, "ok": false, "error": err.Error()}}
		}
		baseName := filepath.Base(resolved)
		if !isAllowedSessionFilename(filepath.Base(absReq)) || !isAllowedSessionFilename(baseName) {
			return []map[string]any{{
				"id":    req.ID,
				"ok":    false,
				"error": fmt.Sprintf("Access denied: %q is not an allowed browser session or history file.", baseName),
			}}
		}
		info, err := os.Stat(resolved)
		if err != nil {
			return []map[string]any{{"id": req.ID, "ok": false, "error": err.Error()}}
		}
		if !info.Mode().IsRegular() {
			return []map[string]any{{"id": req.ID, "ok": false, "error": "Target path is not a regular file."}}
		}
		if info.Size() > maxFileBytes {
			return []map[string]any{{"id": req.ID, "ok": false, "error": "File exceeds 64 MB safety limit."}}
		}
		raw, err := os.ReadFile(resolved)
		if err != nil {
			return []map[string]any{{"id": req.ID, "ok": false, "error": err.Error()}}
		}
		if !hasValidSessionMagic(baseName, raw) {
			return []map[string]any{{
				"id":    req.ID,
				"ok":    false,
				"error": fmt.Sprintf("Access denied: %q header does not match a recognized browser session or SQLite format.", baseName),
			}}
		}
		sourceName := req.SourceName
		if sourceName == "" {
			sourceName = baseName
		}
		encoded := base64.StdEncoding.EncodeToString(raw)
		if len(encoded) <= chunkCharLimit {
			return []map[string]any{{
				"id":         req.ID,
				"ok":         true,
				"rawBase64":  encoded,
				"sourceName": sourceName,
			}}
		}
		totalChunks := (len(encoded) + chunkCharLimit - 1) / chunkCharLimit
		chunks := make([]map[string]any, 0, totalChunks)
		for i := 0; i < totalChunks; i++ {
			start := i * chunkCharLimit
			end := start + chunkCharLimit
			if end > len(encoded) {
				end = len(encoded)
			}
			chunks = append(chunks, map[string]any{
				"id":          req.ID,
				"ok":          true,
				"chunked":     true,
				"rawChunk":    true,
				"chunkIndex":  i,
				"totalChunks": totalChunks,
				"sourceName":  sourceName,
				"data":        encoded[start:end],
			})
		}
		return chunks
	default:
		return []map[string]any{{"id": req.ID, "ok": false, "error": "Unknown command: " + req.Type}}
	}
}

func readNativeMessage(r io.Reader) (NativeRequest, error) {
	var length uint32
	if err := binary.Read(r, binary.LittleEndian, &length); err != nil {
		return NativeRequest{}, err
	}
	if length == 0 || length > 32*1024*1024 {
		return NativeRequest{}, fmt.Errorf("invalid frame length: %d", length)
	}
	buf := make([]byte, length)
	if _, err := io.ReadFull(r, buf); err != nil {
		return NativeRequest{}, err
	}
	var req NativeRequest
	if err := json.Unmarshal(buf, &req); err != nil {
		return NativeRequest{}, err
	}
	return req, nil
}

func writeNativeMessage(w io.Writer, msg any) error {
	payload, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	if err := binary.Write(w, binary.LittleEndian, uint32(len(payload))); err != nil {
		return err
	}
	_, err = w.Write(payload)
	return err
}

func dirExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

type hostTarget struct {
	baseDir     string
	manifestDir string
}

func selectUnixHostDirs(chromiumCandidates []hostTarget, ffCheckDirs []string, ffManifestDir string) ([]string, bool) {
	var chromiumDirs []string
	for _, c := range chromiumCandidates {
		if dirExists(c.baseDir) {
			chromiumDirs = append(chromiumDirs, c.manifestDir)
		}
	}
	installFirefox := false
	for _, d := range ffCheckDirs {
		if dirExists(d) {
			installFirefox = true
			break
		}
	}
	if len(chromiumDirs) == 0 && !installFirefox {
		return []string{chromiumCandidates[0].manifestDir}, true
	}
	if len(chromiumDirs) == 0 {
		chromiumDirs = []string{chromiumCandidates[0].manifestDir}
	}
	return chromiumDirs, installFirefox
}

func installNativeHost(chromeID, firefoxID string) error {
	exePath, err := os.Executable()
	if err != nil {
		return err
	}
	exePath, _ = filepath.EvalSymlinks(exePath)
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	if chromeID == "" {
		chromeID = os.Getenv("SESSIONSYNC_CHROME_ID")
	}
	if chromeID != "" && !chromeIDRe.MatchString(chromeID) {
		return fmt.Errorf("invalid --chrome-id %q (expected 32 lowercase letters a-p from chrome://extensions)", chromeID)
	}
	if chromeID == "" {
		chromeID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
		fmt.Fprintln(os.Stderr, "Note: No --chrome-id supplied. Re-run with: sessionsync-host --install --chrome-id <extension-id>")
	}
	if firefoxID == "" {
		firefoxID = defaultFirefoxID
	}

	chromiumManifest, _ := json.MarshalIndent(map[string]any{
		"name":            hostName,
		"description":     "SessionSync local browser profile scanner (read-only)",
		"path":            exePath,
		"type":            "stdio",
		"allowed_origins": []string{"chrome-extension://" + chromeID + "/"},
	}, "", "  ")

	firefoxManifest, _ := json.MarshalIndent(map[string]any{
		"name":               hostName,
		"description":        "SessionSync local browser profile scanner (read-only)",
		"path":               exePath,
		"type":               "stdio",
		"allowed_extensions": []string{firefoxID},
	}, "", "  ")

	switch runtime.GOOS {
	case "darwin":
		appSupport := filepath.Join(homeDir, "Library", "Application Support")
		candidates := []hostTarget{
			{filepath.Join(appSupport, "Google", "Chrome"), filepath.Join(appSupport, "Google", "Chrome", "NativeMessagingHosts")},
			{filepath.Join(appSupport, "Google", "Chrome Beta"), filepath.Join(appSupport, "Google", "Chrome Beta", "NativeMessagingHosts")},
			{filepath.Join(appSupport, "Google", "Chrome Canary"), filepath.Join(appSupport, "Google", "Chrome Canary", "NativeMessagingHosts")},
			{filepath.Join(appSupport, "Chromium"), filepath.Join(appSupport, "Chromium", "NativeMessagingHosts")},
			{filepath.Join(appSupport, "BraveSoftware", "Brave-Browser"), filepath.Join(appSupport, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts")},
			{filepath.Join(appSupport, "Microsoft Edge"), filepath.Join(appSupport, "Microsoft Edge", "NativeMessagingHosts")},
			{filepath.Join(appSupport, "Arc", "User Data"), filepath.Join(appSupport, "Arc", "User Data", "NativeMessagingHosts")},
			{filepath.Join(appSupport, "Vivaldi"), filepath.Join(appSupport, "Vivaldi", "NativeMessagingHosts")},
		}
		ffDir := filepath.Join(appSupport, "Mozilla", "NativeMessagingHosts")
		chromiumDirs, installFF := selectUnixHostDirs(
			candidates,
			[]string{filepath.Join(appSupport, "Firefox"), filepath.Join(appSupport, "Mozilla")},
			ffDir,
		)
		for _, dir := range chromiumDirs {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return err
			}
			target := filepath.Join(dir, hostName+".json")
			if err := os.WriteFile(target, append(chromiumManifest, '\n'), 0o644); err != nil {
				return err
			}
			fmt.Println("Installed:", target)
		}
		if installFF {
			if err := os.MkdirAll(ffDir, 0o755); err != nil {
				return err
			}
			ffTarget := filepath.Join(ffDir, hostName+".json")
			if err := os.WriteFile(ffTarget, append(firefoxManifest, '\n'), 0o644); err != nil {
				return err
			}
			fmt.Println("Installed:", ffTarget)
		}
	case "linux":
		configDir := os.Getenv("XDG_CONFIG_HOME")
		if configDir == "" {
			configDir = filepath.Join(homeDir, ".config")
		}
		candidates := []hostTarget{
			{filepath.Join(configDir, "google-chrome"), filepath.Join(configDir, "google-chrome", "NativeMessagingHosts")},
			{filepath.Join(configDir, "google-chrome-beta"), filepath.Join(configDir, "google-chrome-beta", "NativeMessagingHosts")},
			{filepath.Join(configDir, "chromium"), filepath.Join(configDir, "chromium", "NativeMessagingHosts")},
			{filepath.Join(configDir, "BraveSoftware", "Brave-Browser"), filepath.Join(configDir, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts")},
			{filepath.Join(configDir, "microsoft-edge"), filepath.Join(configDir, "microsoft-edge", "NativeMessagingHosts")},
			{filepath.Join(configDir, "vivaldi"), filepath.Join(configDir, "vivaldi", "NativeMessagingHosts")},
		}
		ffDir := filepath.Join(homeDir, ".mozilla", "native-messaging-hosts")
		chromiumDirs, installFF := selectUnixHostDirs(candidates, []string{filepath.Join(homeDir, ".mozilla")}, ffDir)
		for _, dir := range chromiumDirs {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return err
			}
			target := filepath.Join(dir, hostName+".json")
			if err := os.WriteFile(target, append(chromiumManifest, '\n'), 0o644); err != nil {
				return err
			}
			fmt.Println("Installed:", target)
		}
		if installFF {
			if err := os.MkdirAll(ffDir, 0o755); err != nil {
				return err
			}
			ffTarget := filepath.Join(ffDir, hostName+".json")
			if err := os.WriteFile(ffTarget, append(firefoxManifest, '\n'), 0o644); err != nil {
				return err
			}
			fmt.Println("Installed:", ffTarget)
		}
	case "windows":
		localAppData := os.Getenv("LOCALAPPDATA")
		if localAppData == "" {
			localAppData = filepath.Join(homeDir, "AppData", "Local")
		}
		appData := os.Getenv("APPDATA")
		if appData == "" {
			appData = filepath.Join(homeDir, "AppData", "Roaming")
		}
		dir := filepath.Join(localAppData, "SessionSync")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		chFile := filepath.Join(dir, hostName+".chromium.json")
		ffFile := filepath.Join(dir, hostName+".firefox.json")
		if err := os.WriteFile(chFile, append(chromiumManifest, '\n'), 0o644); err != nil {
			return err
		}
		if err := os.WriteFile(ffFile, append(firefoxManifest, '\n'), 0o644); err != nil {
			return err
		}
		winSpecs := []struct {
			dataDir string
			regKey  string
		}{
			{filepath.Join(localAppData, "Google", "Chrome"), `HKCU\Software\Google\Chrome\NativeMessagingHosts\` + hostName},
			{filepath.Join(localAppData, "Google", "Chrome Beta"), `HKCU\Software\Google\Chrome Beta\NativeMessagingHosts\` + hostName},
			{filepath.Join(localAppData, "Chromium"), `HKCU\Software\Chromium\NativeMessagingHosts\` + hostName},
			{filepath.Join(localAppData, "BraveSoftware", "Brave-Browser"), `HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\` + hostName},
			{filepath.Join(localAppData, "Microsoft", "Edge"), `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\` + hostName},
			{filepath.Join(localAppData, "Vivaldi"), `HKCU\Software\Vivaldi\NativeMessagingHosts\` + hostName},
		}
		var activeChKeys []string
		for _, s := range winSpecs {
			if dirExists(s.dataDir) {
				activeChKeys = append(activeChKeys, s.regKey)
			}
		}
		if len(activeChKeys) == 0 {
			activeChKeys = []string{winSpecs[0].regKey}
		}
		for _, k := range activeChKeys {
			if err := exec.Command("reg", "add", k, "/ve", "/t", "REG_SZ", "/d", chFile, "/f").Run(); err != nil {
				return fmt.Errorf("reg add %s: %w", k, err)
			}
			fmt.Println("Registered:", k)
		}
		if dirExists(filepath.Join(appData, "Mozilla")) || len(activeChKeys) == 0 {
			ffKey := `HKCU\Software\Mozilla\NativeMessagingHosts\` + hostName
			if err := exec.Command("reg", "add", ffKey, "/ve", "/t", "REG_SZ", "/d", ffFile, "/f").Run(); err != nil {
				return fmt.Errorf("reg add %s: %w", ffKey, err)
			}
			fmt.Println("Registered:", ffKey)
		}
	default:
		return fmt.Errorf("unsupported OS: %s", runtime.GOOS)
	}

	fmt.Println("Done. Reload SessionSync in your browser to scan local profiles.")
	return nil
}

func uninstallNativeHost() error {
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	var files []string
	switch runtime.GOOS {
	case "darwin":
		appSupport := filepath.Join(homeDir, "Library", "Application Support")
		files = []string{
			filepath.Join(appSupport, "Google", "Chrome", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(appSupport, "Google", "Chrome Beta", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(appSupport, "Google", "Chrome Canary", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(appSupport, "Chromium", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(appSupport, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(appSupport, "Microsoft Edge", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(appSupport, "Arc", "User Data", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(appSupport, "Vivaldi", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(appSupport, "Mozilla", "NativeMessagingHosts", hostName+".json"),
		}
	case "linux":
		configDir := os.Getenv("XDG_CONFIG_HOME")
		if configDir == "" {
			configDir = filepath.Join(homeDir, ".config")
		}
		files = []string{
			filepath.Join(configDir, "google-chrome", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(configDir, "google-chrome-beta", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(configDir, "chromium", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(configDir, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(configDir, "microsoft-edge", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(configDir, "vivaldi", "NativeMessagingHosts", hostName+".json"),
			filepath.Join(homeDir, ".mozilla", "native-messaging-hosts", hostName+".json"),
		}
	case "windows":
		localAppData := os.Getenv("LOCALAPPDATA")
		if localAppData == "" {
			localAppData = filepath.Join(homeDir, "AppData", "Local")
		}
		keys := []string{
			`HKCU\Software\Google\Chrome\NativeMessagingHosts\` + hostName,
			`HKCU\Software\Google\Chrome Beta\NativeMessagingHosts\` + hostName,
			`HKCU\Software\Chromium\NativeMessagingHosts\` + hostName,
			`HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\` + hostName,
			`HKCU\Software\Microsoft\Edge\NativeMessagingHosts\` + hostName,
			`HKCU\Software\Vivaldi\NativeMessagingHosts\` + hostName,
			`HKCU\Software\Mozilla\NativeMessagingHosts\` + hostName,
		}
		for _, k := range keys {
			_ = exec.Command("reg", "delete", k, "/f").Run()
		}
		files = []string{
			filepath.Join(localAppData, "SessionSync", hostName+".chromium.json"),
			filepath.Join(localAppData, "SessionSync", hostName+".firefox.json"),
		}
	}
	for _, f := range files {
		if err := os.Remove(f); err == nil {
			fmt.Println("Removed:", f)
		}
	}
	fmt.Println("Done.")
	return nil
}

func flagValue(args []string, name string) string {
	for i := 0; i < len(args)-1; i++ {
		if args[i] == name {
			return args[i+1]
		}
	}
	return ""
}

func printUsage() {
	fmt.Println("SessionSync standalone Native Messaging helper (zero-Node)")
	fmt.Println("Usage:")
	fmt.Println("  sessionsync-host --install [--chrome-id <id>] [--firefox-id <id>]")
	fmt.Println("  sessionsync-host --uninstall")
	fmt.Println("  sessionsync-host --scan [--dir <backup-folder>]")
	fmt.Println("  sessionsync-host --version")
}

func isInteractiveTTY(f *os.File) bool {
	info, err := f.Stat()
	if err != nil {
		return false
	}
	return (info.Mode() & os.ModeCharDevice) != 0
}

func main() {
	args := os.Args[1:]
	if len(args) > 0 {
		switch args[0] {
		case "--version", "-v":
			fmt.Println(hostVersion)
			return
		case "--help", "-h":
			printUsage()
			return
		case "--install":
			if err := installNativeHost(flagValue(args, "--chrome-id"), flagValue(args, "--firefox-id")); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			return
		case "--uninstall":
			if err := uninstallNativeHost(); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			return
		case "--scan":
			homeDir, _ := os.UserHomeDir()
			files := scanProfiles(runtime.GOOS, homeDir, flagValue(args, "--dir"), os.Getenv)
			enc := json.NewEncoder(os.Stdout)
			enc.SetIndent("", "  ")
			_ = enc.Encode(files)
			return
		default:
			if strings.HasPrefix(args[0], "-") && !strings.HasPrefix(args[0], "--parent-window") {
				fmt.Fprintf(os.Stderr, "Unknown flag: %s\n\n", args[0])
				printUsage()
				os.Exit(1)
			}
		}
	}

	if isInteractiveTTY(os.Stdin) {
		printUsage()
		return
	}

	// Default mode: stdio Native Messaging host
	homeDir, _ := os.UserHomeDir()
	reader := bufio.NewReader(os.Stdin)
	writer := bufio.NewWriter(os.Stdout)

	for {
		req, err := readNativeMessage(reader)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return
			}
			_ = writeNativeMessage(writer, map[string]any{"ok": false, "error": err.Error()})
			_ = writer.Flush()
			os.Exit(1)
		}
		responses := handleRequest(req, runtime.GOOS, homeDir, os.Getenv)
		for _, res := range responses {
			if err := writeNativeMessage(writer, res); err != nil {
				os.Exit(1)
			}
		}
		if err := writer.Flush(); err != nil {
			os.Exit(1)
		}
	}
}
