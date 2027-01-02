package main

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"
)

func TestNativeFramingRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	if err := writeNativeMessage(&buf, NativeRequest{ID: "1", Type: "ping"}); err != nil {
		t.Fatalf("writeNativeMessage failed: %v", err)
	}
	req, err := readNativeMessage(&buf)
	if err != nil {
		t.Fatalf("readNativeMessage failed: %v", err)
	}
	if req.Type != "ping" || req.ID != "1" {
		t.Fatalf("unexpected request: %+v", req)
	}
}

func TestScanAndReadFile(t *testing.T) {
	tmpHome := t.TempDir()
	emptyEnv := func(string) string { return "" }

	chromeSessions := filepath.Join(tmpHome, ".config", "google-chrome", "Default", "Sessions")
	if err := os.MkdirAll(chromeSessions, 0o755); err != nil {
		t.Fatal(err)
	}
	sessionPath := filepath.Join(chromeSessions, "Session_123456")
	payload := []byte("SNSS\x03\x00\x00\x00hello")
	if err := os.WriteFile(sessionPath, payload, 0o644); err != nil {
		t.Fatal(err)
	}
	historyPath := filepath.Join(tmpHome, ".config", "google-chrome", "Default", "History")
	if err := os.WriteFile(historyPath, []byte("SQLite format 3\x00dummy"), 0o644); err != nil {
		t.Fatal(err)
	}

	files := scanProfiles("linux", tmpHome, "", emptyEnv)
	if len(files) != 2 {
		t.Fatalf("expected 2 discovered files (Session + History), got %d", len(files))
	}

	// Also verify XDG_CONFIG_HOME override works deterministically
	xdgDir := filepath.Join(tmpHome, "custom-xdg")
	xdgSessions := filepath.Join(xdgDir, "chromium", "Default", "Sessions")
	if err := os.MkdirAll(xdgSessions, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(xdgSessions, "Tabs_777"), payload, 0o644); err != nil {
		t.Fatal(err)
	}
	xdgFiles := scanProfiles("linux", tmpHome, "", func(k string) string {
		if k == "XDG_CONFIG_HOME" {
			return xdgDir
		}
		return ""
	})
	if len(xdgFiles) != 1 || xdgFiles[0].Name != "Tabs_777" {
		t.Fatalf("expected 1 XDG_CONFIG_HOME file (Tabs_777), got %+v", xdgFiles)
	}

	res := handleRequest(NativeRequest{ID: "r1", Type: "read_file", Path: sessionPath}, "linux", tmpHome, emptyEnv)
	if len(res) != 1 || res[0]["ok"] != true {
		t.Fatalf("unexpected read_file response: %+v", res)
	}
	decoded, err := base64.StdEncoding.DecodeString(res[0]["rawBase64"].(string))
	if err != nil || !bytes.Equal(decoded, payload) {
		t.Fatalf("decoded rawBase64 mismatch: err=%v, got=%q", err, decoded)
	}
}

func TestReadFileChunking(t *testing.T) {
	tmpDir := t.TempDir()
	emptyEnv := func(string) string { return "" }
	bigPath := filepath.Join(tmpDir, "Session_99999")
	// 600 KB raw with valid SNSS magic -> ~800 KB base64 (> 650 KB chunkCharLimit -> 2 chunks)
	raw := append([]byte("SNSS\x03\x00\x00\x00"), bytes.Repeat([]byte("A"), 600*1024)...)
	if err := os.WriteFile(bigPath, raw, 0o644); err != nil {
		t.Fatal(err)
	}

	res := handleRequest(NativeRequest{ID: "c1", Type: "read_file", Path: bigPath}, "linux", tmpDir, emptyEnv)
	if len(res) < 2 {
		t.Fatalf("expected chunked response (>=2 chunks), got %d: %+v", len(res), res)
	}
	var joined string
	for i, chunk := range res {
		if chunk["chunked"] != true || chunk["rawChunk"] != true || chunk["chunkIndex"] != i {
			t.Fatalf("unexpected chunk %d metadata: %+v", i, chunk)
		}
		joined += chunk["data"].(string)
	}
	decoded, err := base64.StdEncoding.DecodeString(joined)
	if err != nil || !bytes.Equal(decoded, raw) {
		t.Fatalf("reassembled chunked payload mismatch: err=%v, len=%d", err, len(decoded))
	}
}

func TestReadFileRejectsNonSessionSymlinksAndBadMagic(t *testing.T) {
	tmpDir := t.TempDir()
	emptyEnv := func(string) string { return "" }
	secretPath := filepath.Join(tmpDir, "id_rsa")
	if err := os.WriteFile(secretPath, []byte("PRIVATE KEY"), 0o600); err != nil {
		t.Fatal(err)
	}

	res := handleRequest(NativeRequest{ID: "s1", Type: "read_file", Path: secretPath}, "linux", tmpDir, emptyEnv)
	if res[0]["ok"] != false {
		t.Fatalf("expected non-session file to be rejected, got %+v", res[0])
	}

	symlinkPath := filepath.Join(tmpDir, "Session_1234")
	if err := os.Symlink(secretPath, symlinkPath); err != nil {
		t.Fatal(err)
	}
	resSym := handleRequest(NativeRequest{ID: "s2", Type: "read_file", Path: symlinkPath}, "linux", tmpDir, emptyEnv)
	if resSym[0]["ok"] != false {
		t.Fatalf("expected symlink to non-session file to be rejected, got %+v", resSym[0])
	}

	// Plaintext file named "History" (e.g. shell history, not SQLite) must be rejected by magic check
	fakeHistory := filepath.Join(tmpDir, "History")
	if err := os.WriteFile(fakeHistory, []byte("export AWS_SECRET_ACCESS_KEY=secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	resFake := handleRequest(NativeRequest{ID: "s3", Type: "read_file", Path: fakeHistory}, "linux", tmpDir, emptyEnv)
	if resFake[0]["ok"] != false {
		t.Fatalf("expected plaintext History file to be rejected by magic check, got %+v", resFake[0])
	}
}

func TestExpandUserPathAndBrowserSelection(t *testing.T) {
	env := func(k string) string {
		if k == "LOCALAPPDATA" {
			return `C:\Users\alice\AppData\Local`
		}
		return ""
	}
	if got := expandUserPath("~/Backups", "/Users/alice", env); got != filepath.Join("/Users/alice", "Backups") {
		t.Fatalf("unexpected ~ expansion: %q", got)
	}
	if got := expandUserPath(`%LOCALAPPDATA%\Google\Chrome`, `C:\Users\alice`, env); got != `C:\Users\alice\AppData\Local\Google\Chrome` {
		t.Fatalf("unexpected %%VAR%% expansion: %q", got)
	}

	tmpHome := t.TempDir()
	chromeBase := filepath.Join(tmpHome, "chrome")
	vivaldiBase := filepath.Join(tmpHome, "vivaldi")
	if err := os.MkdirAll(chromeBase, 0o755); err != nil {
		t.Fatal(err)
	}
	dirs, installFF := selectUnixHostDirs(
		[]hostTarget{
			{chromeBase, filepath.Join(chromeBase, "NativeMessagingHosts")},
			{vivaldiBase, filepath.Join(vivaldiBase, "NativeMessagingHosts")},
		},
		[]string{filepath.Join(tmpHome, ".mozilla")},
		filepath.Join(tmpHome, ".mozilla", "native-messaging-hosts"),
	)
	if len(dirs) != 1 || dirs[0] != filepath.Join(chromeBase, "NativeMessagingHosts") || installFF {
		t.Fatalf("expected only installed chrome dir and installFF=false, got dirs=%v installFF=%v", dirs, installFF)
	}
	if classifyFormat("SafariTabs.db") != "safari-tabsdb" || classifyFormat("History.db") != "safari-history" {
		t.Fatalf("unexpected Safari SQLite format classification")
	}
}
