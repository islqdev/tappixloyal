package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"time"

	qrcode "github.com/skip2/go-qrcode"
)

func telegramCardPNG(code string) ([]byte, error) {
	if len(code) != 6 || nonDigits.MatchString(code) {
		return nil, errors.New("invalid customer code")
	}
	return qrcode.Encode(code, qrcode.Medium, 512)
}

func telegramSendCard(ctx context.Context, base, token string, chatID int64, code, caption string, keyboard any) error {
	png, err := telegramCardPNG(code)
	if err != nil {
		return err
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if err = writer.WriteField("chat_id", strconv.FormatInt(chatID, 10)); err != nil {
		return err
	}
	if len([]rune(caption)) > 1000 {
		caption = string([]rune(caption)[:1000])
	}
	if err = writer.WriteField("caption", caption); err != nil {
		return err
	}
	if keyboard != nil {
		markup, err := json.Marshal(keyboard)
		if err != nil {
			return err
		}
		if err = writer.WriteField("reply_markup", string(markup)); err != nil {
			return err
		}
	}
	file, err := writer.CreateFormFile("photo", "tappix-card.png")
	if err != nil {
		return err
	}
	if _, err = file.Write(png); err != nil {
		return err
	}
	if err = writer.Close(); err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/bot"+token+"/sendPhoto", &body)
	if err != nil {
		return errors.New("telegram photo request invalid")
	}
	request.Header.Set("Content-Type", writer.FormDataContentType())
	response, err := (&http.Client{Timeout: 15 * time.Second}).Do(request)
	if err != nil {
		return errors.New("telegram photo delivery failed")
	}
	defer response.Body.Close()
	var result struct {
		OK          bool   `json:"ok"`
		Description string `json:"description"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 65536)).Decode(&result) != nil || response.StatusCode != http.StatusOK || !result.OK {
		if strings.Contains(strings.ToLower(result.Description), "url") {
			return errors.New("telegram photo rejected: invalid button URL")
		}
		return errors.New("telegram photo rejected")
	}
	return nil
}
