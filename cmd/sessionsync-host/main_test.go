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

	files := scanProfiles("linux", tmpHome, "")
	if len(files) != 2 {
		t.Fatalf("expected 2 discovered files (Session + History), got %d", len(files))
	}

	res := handleRequest(NativeRequest{ID: "r1", Type: "read_file", Path: sessionPath}, "linux", tmpHome)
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
	bigPath := filepath.Join(tmpDir, "Session_99999")
	// 600 KB raw -> ~800 KB base64 (> 650 KB chunkCharLimit -> 2 chunks)
	raw := bytes.Repeat([]byte("A"), 600*1024)
	if err := os.WriteFile(bigPath, raw, 0o644); err != nil {
		t.Fatal(err)
	}

	res := handleRequest(NativeRequest{ID: "c1", Type: "read_file", Path: bigPath}, "linux", tmpDir)
	if len(res) < 2 {
		t.Fatalf("expected chunked response (>=2 chunks), got %d", len(res))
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

func TestReadFileRejectsNonSessionAndSymlinks(t *testing.T) {
	tmpDir := t.TempDir()
	secretPath := filepath.Join(tmpDir, "id_rsa")
	if err := os.WriteFile(secretPath, []byte("PRIVATE KEY"), 0o600); err != nil {
		t.Fatal(err)
	}

	res := handleRequest(NativeRequest{ID: "s1", Type: "read_file", Path: secretPath}, "linux", tmpDir)
	if res[0]["ok"] != false {
		t.Fatalf("expected non-session file to be rejected, got %+v", res[0])
	}

	symlinkPath := filepath.Join(tmpDir, "Session_1234")
	if err := os.Symlink(secretPath, symlinkPath); err != nil {
		t.Fatal(err)
	}
	resSym := handleRequest(NativeRequest{ID: "s2", Type: "read_file", Path: symlinkPath}, "linux", tmpDir)
	if resSym[0]["ok"] != false {
		t.Fatalf("expected symlink to non-session file to be rejected, got %+v", resSym[0])
	}
}
