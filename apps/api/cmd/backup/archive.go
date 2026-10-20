package main

import (
	"archive/tar"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

type fileRecord struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}
type manifest struct {
	Format    int          `json:"format"`
	CreatedAt time.Time    `json:"createdAt"`
	Migration int64        `json:"migration"`
	Database  fileRecord   `json:"database"`
	Files     []fileRecord `json:"files"`
}

var safeName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$`)
var errArchive = errors.New("invalid or incomplete backup archive")

type limitedWriter struct {
	w         io.Writer
	remaining int64
}

func (w *limitedWriter) Write(p []byte) (int, error) {
	if int64(len(p)) > w.remaining {
		return 0, errors.New("backup byte limit exceeded")
	}
	n, err := w.w.Write(p)
	w.remaining -= int64(n)
	return n, err
}
func regularFile(path string) (*os.File, os.FileInfo, error) {
	fd, err := syscall.Open(path, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, err
	}
	f := os.NewFile(uintptr(fd), path)
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		f.Close()
		return nil, nil, errArchive
	}
	return f, info, nil
}
func archiveFile(tw *tar.Writer, path, name string, expected int64) (fileRecord, error) {
	f, info, err := regularFile(path)
	if err != nil {
		return fileRecord{}, err
	}
	defer f.Close()
	if expected >= 0 && info.Size() != expected {
		return fileRecord{}, errArchive
	}
	record := fileRecord{Name: name, Size: info.Size()}
	if err = tw.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: info.Size(), Typeflag: tar.TypeReg}); err != nil {
		return record, err
	}
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(tw, hash), f)
	if err != nil {
		return record, err
	}
	if n != info.Size() {
		return record, errArchive
	}
	record.SHA256 = hex.EncodeToString(hash.Sum(nil))
	return record, nil
}
func packBundle(out io.Writer, dump, uploads string, files []fileRecord, migration, limit int64) error {
	tw := tar.NewWriter(&limitedWriter{w: out, remaining: limit})
	m := manifest{Format: 1, CreatedAt: time.Now().UTC(), Migration: migration, Files: []fileRecord{}}
	var err error
	m.Database, err = archiveFile(tw, dump, "database.dump", -1)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	if len(files) > 100000 {
		return errArchive
	}
	for _, f := range files {
		if !safeName.MatchString(f.Name) || f.Size < 0 || seen[f.Name] {
			return errArchive
		}
		seen[f.Name] = true
		record, err := archiveFile(tw, filepath.Join(uploads, f.Name), "uploads/"+f.Name, f.Size)
		if err != nil {
			return err
		}
		m.Files = append(m.Files, record)
	}
	data, err := json.Marshal(m)
	if err != nil || len(data) > 16<<20 {
		return errArchive
	}
	if err = tw.WriteHeader(&tar.Header{Name: "manifest.json", Mode: 0600, Size: int64(len(data)), Typeflag: tar.TypeReg}); err != nil {
		return err
	}
	if _, err = tw.Write(data); err != nil {
		return err
	}
	return tw.Close()
}

// Only a new destination is accepted. No links, arbitrary paths or duplicate
// entries can be extracted, and partial output is removed on any failed check.
func restoreBundle(in io.Reader, target string, limit int64) (result error) {
	if !filepath.IsAbs(target) {
		return errArchive
	}
	if err := os.Mkdir(target, 0700); err != nil {
		return err
	}
	defer func() {
		if result != nil {
			os.RemoveAll(target)
		}
	}()
	if err := os.Mkdir(filepath.Join(target, "uploads"), 0700); err != nil {
		return err
	}
	tr := tar.NewReader(in)
	seen := map[string]fileRecord{}
	var m manifest
	hasManifest := false
	var total int64
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if h.Typeflag != tar.TypeReg || h.Size < 0 || h.Size > limit-total || len(seen) > 100001 {
			return errArchive
		}
		if _, ok := seen[h.Name]; ok {
			return errArchive
		}
		total += h.Size
		if h.Name == "manifest.json" {
			if hasManifest || h.Size > 16<<20 {
				return errArchive
			}
			hasManifest = true
			data, err := io.ReadAll(tr)
			if err != nil {
				return err
			}
			if err = json.Unmarshal(data, &m); err != nil {
				return err
			}
			if err = os.WriteFile(filepath.Join(target, h.Name), data, 0600); err != nil {
				return err
			}
			continue
		}
		if h.Name != "database.dump" && !(strings.HasPrefix(h.Name, "uploads/") && safeName.MatchString(strings.TrimPrefix(h.Name, "uploads/"))) {
			return errArchive
		}
		f, err := os.OpenFile(filepath.Join(target, h.Name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		hash := sha256.New()
		n, copyErr := io.Copy(io.MultiWriter(f, hash), tr)
		closeErr := f.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
		if n != h.Size {
			return errArchive
		}
		seen[h.Name] = fileRecord{Name: h.Name, Size: n, SHA256: hex.EncodeToString(hash.Sum(nil))}
	}
	if !hasManifest || m.Format != 1 || m.Database.Name != "database.dump" || m.Database.Size <= 0 || len(m.Files) > 100000 || len(seen) != len(m.Files)+1 {
		return errArchive
	}
	for _, record := range append(m.Files, m.Database) {
		actual, ok := seen[record.Name]
		if !ok || actual != record {
			return errArchive
		}
		delete(seen, record.Name)
	}
	if len(seen) != 0 {
		return errArchive
	}
	return nil
}
