package httpapi

import (
	"encoding/csv"
	"strings"
	"testing"
)

func TestCSVSecurityCustomerTextCells(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	for _, tc := range []struct{ input, want string }{
		{"=1+1", "\t=1+1"},
		{"+77001234567", "\t+77001234567"},
		{"-1+2", "\t-1+2"},
		{"@SUM(1)", "\t@SUM(1)"},
		{" \t=1+1", "\t \t=1+1"},
		{"\r\n=1+1", "\t\r\n=1+1"},
		{"\ufeff=1+1", "\t\ufeff=1+1"},
		{"\uff1d1+1", "\t\uff1d1+1"},
		{"\uff0b1", "\t\uff0b1"},
		{"\uff0d1", "\t\uff0d1"},
		{"\uff201", "\t\uff201"},
		{"Name, \"quoted\"\nsecond line", "Name, \"quoted\"\nsecond line"},
		{"Madina", "Madina"},
	} {
		t.Run(tc.input, func(t *testing.T) {
			f.exec(t, `UPDATE customers SET first_name=$2,last_name=$2 WHERE id=$1`, f.customers[0], tc.input)
			w := f.call("GET", "/api/v1/customers/export", token, "", "")
			tenantGuestStatus(t, w, 200)
			raw := strings.TrimPrefix(w.Body.String(), "\ufeff")
			rows, err := csv.NewReader(strings.NewReader(raw)).ReadAll()
			if err != nil {
				t.Fatal(err)
			}
			if len(rows) != 2 || len(rows[1]) != 8 {
				t.Fatalf("unexpected CSV shape: %v", rows)
			}
			want := strings.ReplaceAll(tc.want, "\r\n", "\n") // encoding/csv normalizes CRLF.
			if rows[1][0] != want || rows[1][1] != want {
				t.Fatalf("unprotected text: %q", rows[1][:2])
			}
			if rows[1][2] != "\t+77001110000" {
				t.Fatalf("phone not preserved as text: %q", rows[1][2])
			}
			if rows[1][4] != "1" || rows[1][5] != "111" {
				t.Fatal("numeric metrics changed")
			}
			if strings.HasPrefix(tc.want, "\t") && !strings.HasPrefix(raw[strings.Index(raw, "\n")+1:], "\"\t") {
				t.Fatal("protective tab must be inside a quoted CSV field")
			}
		})
	}
}
