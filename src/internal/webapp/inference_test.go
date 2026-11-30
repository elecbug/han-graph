package webapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"github.com/elecbug/han-graph/internal/account"
	"github.com/elecbug/han-graph/internal/graph"
)

func TestInferencePairsAndFirstAttempts(t *testing.T) {
	dir := filepath.Join("..", "..", "..", "dataset")
	g, err := graph.Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	catalog, err := LoadInference(filepath.Join(dir, "inference.json"), g)
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog.Order) != 50 || catalog.Order[0] != "織造" || catalog.Order[1] != "毛織物" {
		t.Fatal("unexpected inference set")
	}
	for _, key := range catalog.Order {
		q := catalog.Questions[key]
		choices := append([]graph.Word{q.Target.Word}, q.Foils...)
		translations := map[string]map[string]bool{}
		for _, w := range choices {
			data, err := json.Marshal(w)
			if err != nil {
				t.Fatal(err)
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(data, &fields); err != nil {
				t.Fatal(err)
			}
			for _, lang := range strings.Fields("ko en ru uz ky zh ja es vi ne mn th") {
				var label string
				if err := json.Unmarshal(fields["meaning_"+lang], &label); err != nil {
					t.Fatal(key, lang, err)
				}
				label = strings.TrimRight(strings.ToLower(strings.TrimSpace(label)), ".。")
				if translations[lang] == nil {
					translations[lang] = map[string]bool{}
				}
				if label == "" || translations[lang][label] {
					t.Fatal("missing or indistinguishable choice", key, lang, label)
				}
				translations[lang][label] = true
			}
		}
	}
	file := filepath.Join(t.TempDir(), "accounts.db")
	store, err := account.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	user, err := store.Register("learner", "meaning-inference-password")
	if err != nil {
		t.Fatal(err)
	}
	token, err := store.StartSession(user.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	handler := New(g, Practice{}, Options{Accounts: store, Inference: catalog})
	call := func(method, path, body, owner string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Account-ID", owner)
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		return out
	}
	if out := call("GET", "/api/inference?target="+url.QueryEscape("織造"), "", ""); out.Code != 200 || !strings.Contains(out.Body.String(), "견직물") {
		t.Fatal(out.Code)
	}
	const path = "/api/account/inference"
	const first = `{"target":"毛織物","selected":"綿織物","hinted":true}`
	if out := call("POST", path, first, "someone-else"); out.Code != 401 {
		t.Fatal("owner", out.Code)
	}
	if out := call("POST", path, `{"target":"毛織物","selected":"裁縫"}`, user.ID); out.Code != 400 {
		t.Fatal("unknown option", out.Code)
	}
	for _, body := range []string{first, `{"target":"毛織物","selected":"毛織物","hinted":false}`} {
		out := call("POST", path, body, user.ID)
		var saved []account.InferenceAttempt
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &saved) != nil || len(saved) != 1 || saved[0] != (account.InferenceAttempt{Target: "毛織物", Selected: "綿織物", Transfer: true, Hinted: true}) {
			t.Fatal("first answer changed", out.Code, out.Body.String())
		}
	}
}
