package httpapi

import (
	"bytes"
	"context"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTelegramCardPhoto(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/bottest/sendPhoto" {
			t.Error("wrong method")
		}
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Fatal(err)
		}
		defer r.MultipartForm.RemoveAll()
		if r.FormValue("chat_id") != "42" || r.FormValue("caption") != "Card" {
			t.Error("missing card information")
		}
		file, _, err := r.FormFile("photo")
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		data, err := io.ReadAll(file)
		if err != nil {
			t.Fatal(err)
		}
		image, err := png.Decode(bytes.NewReader(data))
		if err != nil || image.Bounds().Dx() != 512 {
			t.Fatal("invalid QR PNG")
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"ok":true}`)
	}))
	defer server.Close()
	if err := telegramSendCard(context.Background(), server.URL, "test", 42, "123456", "Card", map[string]any{}); err != nil {
		t.Fatal(err)
	}
	for _, code := range []string{"link_secret", "https://example.com", "12345", "12345x"} {
		if _, err := telegramCardPNG(code); err == nil {
			t.Fatal("QR accepted a non-customer code")
		}
	}
}
