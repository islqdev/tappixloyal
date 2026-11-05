package main

import (
	"archive/tar"
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestBundleRoundTrip(t *testing.T) {
	root := t.TempDir()
	uploads := filepath.Join(root, "source")
	os.Mkdir(uploads, 0700)
	os.WriteFile(filepath.Join(uploads, "card.png"), []byte("synthetic-upload"), 0600)
	dump := filepath.Join(root, "source.dump")
	os.WriteFile(dump, []byte("synthetic-dump"), 0600)
	var out bytes.Buffer
	if err := packBundle(&out, dump, uploads, []fileRecord{{Name: "card.png", Size: 16}}, 54, 1<<20); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(root, "restored")
	if err := restoreBundle(bytes.NewReader(out.Bytes()), target, 1<<20); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"database.dump", "uploads/card.png", "manifest.json"} {
		if _, err := os.Stat(filepath.Join(target, path)); err != nil {
			t.Fatal(err)
		}
	}
	if err := restoreBundle(bytes.NewReader(out.Bytes()), target, 1<<20); err == nil {
		t.Fatal("existing destination accepted")
	}
	corrupted := bytes.Replace(out.Bytes(), []byte("synthetic-upload"), []byte("corrupted-upload"), 1)
	if err := restoreBundle(bytes.NewReader(corrupted), filepath.Join(root, "corrupt"), 1<<20); err == nil {
		t.Fatal("corruption accepted")
	}
	if _, err := os.Stat(filepath.Join(root, "corrupt")); !os.IsNotExist(err) {
		t.Fatal("failed restore left partial data")
	}
}

func TestBundleRejectsUnsafeFiles(t *testing.T) {
	root := t.TempDir()
	dump := filepath.Join(root, "db")
	os.WriteFile(dump, []byte("db"), 0600)
	os.Symlink(dump, filepath.Join(root, "link"))
	for _, f := range []fileRecord{{Name: "../db", Size: 2}, {Name: "link", Size: 2}, {Name: "missing", Size: 2}, {Name: "db", Size: 3}} {
		if err := packBundle(&bytes.Buffer{}, dump, root, []fileRecord{f}, 54, 1<<20); err == nil {
			t.Fatalf("unsafe file accepted: %s", f.Name)
		}
	}
	if err := packBundle(&bytes.Buffer{}, dump, root, nil, 54, 1); err == nil {
		t.Fatal("size limit ignored")
	}
}

func TestRestoreRejectsUnsafeTar(t *testing.T) {
	for _, name := range []string{"../outside", "/absolute", "uploads/../../outside", "uploads/sub/file", "other"} {
		var b bytes.Buffer
		tw := tar.NewWriter(&b)
		tw.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: 1})
		tw.Write([]byte("x"))
		tw.Close()
		if err := restoreBundle(&b, filepath.Join(t.TempDir(), "restore"), 1<<20); err == nil {
			t.Fatalf("accepted %s", name)
		}
	}
}

func TestRestoreRejectsLinksDuplicatesAndMissingManifest(t *testing.T) {
	for _, headers := range [][]tar.Header{
		{{Name: "uploads/link", Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd"}},
		{{Name: "database.dump", Typeflag: tar.TypeReg}, {Name: "database.dump", Typeflag: tar.TypeReg}},
		{{Name: "database.dump", Typeflag: tar.TypeReg}},
	} {
		var b bytes.Buffer
		tw := tar.NewWriter(&b)
		for _, h := range headers {
			if err := tw.WriteHeader(&h); err != nil {
				t.Fatal(err)
			}
		}
		if err := tw.Close(); err != nil {
			t.Fatal(err)
		}
		if err := restoreBundle(&b, filepath.Join(t.TempDir(), "restore"), 1<<20); err == nil {
			t.Fatal("unsafe archive accepted")
		}
	}
}

func TestBackupCancellationStopsIO(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	var b bytes.Buffer
	if _, err := (contextWriter{ctx, &b}).Write([]byte("private")); err == nil || b.Len() != 0 {
		t.Fatal("cancelled writer continued")
	}
	if _, err := (contextReader{ctx, bytes.NewBufferString("private")}).Read(make([]byte, 7)); err == nil {
		t.Fatal("cancelled reader continued")
	}
}
