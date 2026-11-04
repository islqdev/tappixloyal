package httpapi

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/mail"
	"strings"
	"testing"
	"time"
)

func reportHeaderFixtureInput() reportScheduleInput {
	return reportScheduleInput{Name: "Fixture", Channel: "email", Recipients: []string{"recipient@example.test"}, Frequency: "daily", Format: "csv", SendHour: 9}
}

func TestReportScheduleRejectsUnsafeHeadersBeforePersistence(t *testing.T) {
	cases := []struct{ name, subject, recipient string }{
		{"CRLF", "Fixture\r\nX-Fixture: invalid", "recipient@example.test"},
		{"CR", "Fixture\rX-Fixture: invalid", "recipient@example.test"},
		{"LF", "Fixture\nX-Fixture: invalid", "recipient@example.test"},
		{"trailing control", "Fixture\n", "recipient@example.test"},
		{"leading control", "\rFixture", "recipient@example.test"},
		{"NUL", "Fixture\x00", "recipient@example.test"},
		{"tab", "Fixture\t", "recipient@example.test"},
		{"DEL", "Fixture\x7f", "recipient@example.test"},
		{"recipient newline", "Fixture", "recipient@example.test\r\nX-Fixture: invalid"},
		{"recipient trailing control", "Fixture", "recipient@example.test\n"},
		{"recipient list", "Fixture", "first@example.test, second@example.test"},
		{"invalid recipient", "Fixture", "invalid"},
	}
	// A nil database ensures both handlers reject the request before any persistence.
	a := &api{}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			in := reportHeaderFixtureInput()
			in.Name, in.Recipients = tc.subject, []string{tc.recipient}
			raw, err := json.Marshal(in)
			if err != nil {
				t.Fatal(err)
			}
			for _, handler := range []http.HandlerFunc{a.createReportSchedule, a.updateReportSchedule} {
				w := httptest.NewRecorder()
				handler(w, httptest.NewRequest("POST", "/", bytes.NewReader(raw)))
				if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "VALIDATION_ERROR") {
					t.Fatalf("unsafe header accepted: %d %s", w.Code, w.Body.String())
				}
			}
		})
	}
}

func TestReportScheduleHeaderValidationPreservesValidInputs(t *testing.T) {
	for _, channel := range []string{"email", "whatsapp", "webhook"} {
		t.Run(channel, func(t *testing.T) {
			in := reportHeaderFixtureInput()
			in.Name = "  \u041e\u0442\u0447\u0451\u0442 \u049b\u0430\u0437\u0430\u049b\u0448\u0430  "
			in.Channel = channel
			switch channel {
			case "email":
				in.Recipients = []string{"  Fixture <recipient@example.test>  "}
			case "whatsapp":
				in.Recipients = []string{" +77000000000 "}
			case "webhook":
				in.Recipients = []string{" 00000000-0000-4000-8000-000000000001 "}
			}
			if message := validateReportInput(&in); message != "" {
				t.Fatal(message)
			}
			if in.Name != strings.TrimSpace(in.Name) || in.Recipients[0] != strings.TrimSpace(in.Recipients[0]) {
				t.Fatal("valid inputs were not normalized")
			}
		})
	}
}

func TestReportEmailRejectsUnsafeHeaders(t *testing.T) {
	t.Setenv("PAID_EGRESS_ENABLED", "true")
	messages := authSMTPFixture(t)
	for _, tc := range []struct{ name, field, value string }{
		{"subject CRLF", "subject", "Fixture\r\nX-Fixture: invalid"},
		{"subject LF", "subject", "Fixture\nX-Fixture: invalid"},
		{"subject CR", "subject", "Fixture\rX-Fixture: invalid"},
		{"subject NUL", "subject", "Fixture\x00"},
		{"subject invalid UTF8", "subject", "Fixture\xff"},
		{"recipient header", "to", "recipient@example.test\r\nX-Fixture: invalid"},
		{"recipient list", "to", "first@example.test, second@example.test"},
		{"recipient invalid", "to", "invalid"},
		{"sender header", "from", "Fixture <sender@example.test>\r\nX-Fixture: invalid"},
		{"sender encoded control", "from", "=?UTF-8?Q?Fixture=0D=0A?= <sender@example.test>"},
		{"sender list", "from", "first@example.test, second@example.test"},
		{"sender invalid", "from", "invalid"},
		{"filename header", "filename", "fixture.csv\r\nX-Fixture: invalid"},
		{"filename NUL", "filename", "fixture\x00.csv"},
		{"content type header", "contentType", "text/csv\r\nX-Fixture: invalid"},
		{"content type invalid", "contentType", "invalid"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			values := map[string]string{"from": "Fixture <sender@example.test>", "to": "recipient@example.test", "subject": "Fixture", "filename": "fixture.csv", "contentType": "text/csv"}
			values[tc.field] = tc.value
			t.Setenv("SMTP_FROM", values["from"])
			err := sendEmailAttachment(t.Context(), values["to"], values["subject"], "synthetic fixture", []byte("synthetic attachment"), values["filename"], values["contentType"])
			if err == nil {
				t.Error("unsafe header accepted")
			}
			select {
			case <-messages:
				t.Error("unsafe headers reached SMTP DATA")
			default:
			}
		})
	}
}

func TestReportEmailHeadersRoundTrip(t *testing.T) {
	for _, tc := range []struct{ name, subject, displayName, filename string }{
		{"ASCII", "Tappix: Weekly fixture", `Fixture, "Reports"`, `fixture "Q1"\report.csv`},
		{"Unicode", "Tappix: \u041e\u0442\u0447\u0451\u0442 \u049b\u0430\u0437\u0430\u049b\u0448\u0430", "\u041e\u0442\u0447\u0451\u0442\u044b", "\u043e\u0442\u0447\u0451\u0442.csv"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("PAID_EGRESS_ENABLED", "true")
			messages := authSMTPFixture(t)
			from := &mail.Address{Name: tc.displayName, Address: "sender@example.test"}
			to := &mail.Address{Name: tc.displayName, Address: "recipient@example.test"}
			t.Setenv("SMTP_FROM", from.String())
			body := "Synthetic report\n--tappix-report-boundary\nBody continues"
			artifact := bytes.Repeat([]byte("synthetic attachment\n"), 20)
			if err := sendEmailAttachment(t.Context(), to.String(), tc.subject, body, artifact, tc.filename, "text/csv; charset=utf-8"); err != nil {
				t.Fatal(err)
			}
			var raw string
			select {
			case raw = <-messages:
			case <-time.After(2 * time.Second):
				t.Fatal("report did not reach local SMTP fixture")
			}
			message, err := mail.ReadMessage(strings.NewReader(raw))
			if err != nil {
				t.Fatal(err)
			}
			if len(message.Header) != 5 {
				t.Fatalf("unexpected message headers: %v", message.Header)
			}
			for key, values := range message.Header {
				if len(values) != 1 || strings.IndexFunc(values[0], func(r rune) bool { return r > 127 }) >= 0 {
					t.Fatalf("header %s is duplicated or contains unencoded Unicode", key)
				}
			}
			subject, err := new(mime.WordDecoder).DecodeHeader(message.Header.Get("Subject"))
			if err != nil || subject != tc.subject {
				t.Fatalf("subject = %q, err = %v", subject, err)
			}
			for key, want := range map[string]*mail.Address{"From": from, "To": to} {
				got, err := message.Header.AddressList(key)
				if err != nil || len(got) != 1 || *got[0] != *want {
					t.Fatalf("%s did not round trip: %v %v", key, got, err)
				}
			}
			kind, params, err := mime.ParseMediaType(message.Header.Get("Content-Type"))
			if err != nil || kind != "multipart/mixed" {
				t.Fatalf("invalid multipart header: %s %v", kind, err)
			}
			reader := multipart.NewReader(message.Body, params["boundary"])
			part, err := reader.NextPart()
			if err != nil {
				t.Fatal(err)
			}
			text, err := io.ReadAll(part)
			if err != nil || string(text) != body {
				t.Fatalf("body changed: %q %v", text, err)
			}
			part, err = reader.NextPart()
			if err != nil {
				t.Fatal(err)
			}
			disposition, fileParams, err := mime.ParseMediaType(part.Header.Get("Content-Disposition"))
			if err != nil || disposition != "attachment" || fileParams["filename"] != tc.filename {
				t.Fatalf("filename did not round trip: %v %v", fileParams, err)
			}
			if len(part.Header) != 3 || part.Header.Get("Content-Transfer-Encoding") != "base64" || part.Header.Get("Content-Type") != "text/csv; charset=utf-8" {
				t.Fatalf("invalid file headers: %v", part.Header)
			}
			file, err := io.ReadAll(base64.NewDecoder(base64.StdEncoding, part))
			if err != nil || !bytes.Equal(file, artifact) {
				t.Fatalf("attachment changed: %v", err)
			}
			if _, err := reader.NextPart(); err != io.EOF {
				t.Fatalf("unexpected extra MIME part: %v", err)
			}
		})
	}
}

func TestReportEmailRejectsLegacyUnsafeSchedule(t *testing.T) {
	t.Setenv("PAID_EGRESS_ENABLED", "true")
	t.Setenv("SMTP_FROM", "sender@example.test")
	messages := authSMTPFixture(t)
	status, _ := sendReport(t.Context(), nil, "fixture", "fixture", "fixture", "email", []string{"recipient@example.test"}, "Legacy\r\nX-Fixture: invalid", reportData{Company: "Synthetic company"}, []byte("fixture"), "fixture.csv", "text/csv", 0)
	if status != "failed" {
		t.Fatalf("unsafe persisted schedule status = %s", status)
	}
	select {
	case <-messages:
		t.Fatal("unsafe persisted schedule reached SMTP DATA")
	default:
	}
}
