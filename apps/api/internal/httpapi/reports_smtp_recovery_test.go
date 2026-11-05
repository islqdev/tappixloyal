package httpapi

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/textproto"
	"strings"
	"testing"
	"time"
)

// A loopback SMTP peer that acknowledges DATA and disconnects before QUIT.
func TestReportSMTPAcceptedDataSurvivesQuitDisconnect(t *testing.T) {
	t.Setenv("PAID_EGRESS_ENABLED", "true")
	t.Setenv("SMTP_FROM", "sender@example.test")
	t.Setenv("SMTP_USERNAME", "")
	t.Setenv("SMTP_TLS", "false")
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	host, port, _ := net.SplitHostPort(listener.Addr().String())
	t.Setenv("SMTP_HOST", host)
	t.Setenv("SMTP_PORT", port)
	done := make(chan error, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			done <- err
			return
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
		reader := textproto.NewReader(bufio.NewReader(conn))
		fmt.Fprint(conn, "220 synthetic SMTP\r\n")
		for {
			line, err := reader.ReadLine()
			if err != nil {
				done <- err
				return
			}
			switch {
			case strings.HasPrefix(line, "EHLO"), strings.HasPrefix(line, "HELO"), strings.HasPrefix(line, "MAIL"), strings.HasPrefix(line, "RCPT"):
				fmt.Fprint(conn, "250 accepted\r\n")
			case line == "DATA":
				fmt.Fprint(conn, "354 send message\r\n")
				if _, err := io.Copy(io.Discard, reader.DotReader()); err != nil {
					done <- err
					return
				}
				_, err = fmt.Fprint(conn, "250 queued\r\n")
				done <- err
				return
			default:
				done <- fmt.Errorf("unexpected SMTP command %q", line)
				return
			}
		}
	}()
	err = sendEmailAttachment(t.Context(), "recipient@example.test", "Synthetic report", "body", []byte("attachment"), "report.csv", "text/csv")
	if peerErr := <-done; peerErr != nil {
		t.Fatal(peerErr)
	}
	if err != nil {
		t.Fatalf("acknowledged SMTP DATA must be retained despite QUIT disconnect: %v", err)
	}
}

func TestReportSMTPCancellationClosesBlockedConnection(t *testing.T) {
	t.Setenv("PAID_EGRESS_ENABLED", "true")
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	host, port, _ := net.SplitHostPort(listener.Addr().String())
	t.Setenv("SMTP_HOST", host)
	t.Setenv("SMTP_PORT", port)
	accepted := make(chan net.Conn, 1)
	go func() {
		conn, err := listener.Accept()
		if err == nil {
			accepted <- conn
		}
	}()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- sendEmailAttachment(ctx, "recipient@example.test", "Synthetic report", "body", nil, "report.csv", "text/csv")
	}()
	var conn net.Conn
	select {
	case conn = <-accepted:
	case <-time.After(time.Second):
		t.Fatal("SMTP not connected")
	}
	defer conn.Close()
	cancel()
	select {
	case err = <-done:
		if err == nil {
			t.Fatal("canceled SMTP succeeded")
		}
	case <-time.After(time.Second):
		t.Fatal("SMTP did not stop on cancellation")
	}
}
