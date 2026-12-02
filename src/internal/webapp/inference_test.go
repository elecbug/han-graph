package webapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"slices"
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
	if len(catalog.Order) != 250 || catalog.Order[0] != "織造" || catalog.Order[1] != "毛織物" {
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
	t.Run("completed exam keeps five linked pairs, scores and saved meanings", func(t *testing.T) {
		const endpoint = "/api/account/inference/rounds"
		answers := make([]inferenceSelection, 10)
		for i, target := range catalog.Order[50:60] {
			q := catalog.Questions[target]
			pick := target
			if i%3 == 0 {
				pick = q.Foils[1].Hanja
			}
			answers[i] = inferenceSelection{target, pick, i%2 == 0}
		}
		post := func(answers []inferenceSelection, id string) int {
			body, err := json.Marshal(map[string]any{"id": strings.Repeat("a", 32), "answers": answers})
			if err != nil {
				t.Fatal(err)
			}
			return call("POST", endpoint, string(body), id).Code
		}
		bad := slices.Clone(answers)
		bad[2], bad[3] = bad[3], bad[2]
		duplicate := slices.Clone(answers)
		copy(duplicate[2:4], answers[:2])
		unpaired := slices.Clone(answers)
		unpaired[1], unpaired[3] = unpaired[3], unpaired[1]
		invalid := slices.Clone(answers)
		invalid[7].Selected = "unknown"
		for _, list := range [][]inferenceSelection{answers[:9], bad, duplicate, unpaired, invalid} {
			if code := post(list, user.ID); code != 400 {
				t.Fatalf("invalid exam returned %d", code)
			}
		}
		if code := post(answers, "wrong-owner"); code != 401 {
			t.Fatal(code)
		}
		for i := 0; i < 2; i++ {
			if code := post(answers, user.ID); code != 200 {
				t.Fatal(code)
			}
		}
		changed := slices.Clone(answers)
		changed[0].Hinted = !changed[0].Hinted
		if code := post(changed, user.ID); code != 409 {
			t.Fatal(code)
		}
		var page account.PracticeHistory
		response := call("GET", "/api/account/practice", "", "")
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &page) != nil || len(page.Rounds) != 1 {
			t.Fatal(response.Code, page)
		}
		saved := page.Rounds[0]
		if saved.Correct != 6 || saved.Level != account.InferenceLevel || len(saved.Answers) != 10 || saved.CompletedAt.IsZero() {
			t.Fatal(saved)
		}
		for i, a := range saved.Answers {
			if a.Question != answers[i].Target || a.Selected.Hanja != answers[i].Selected || a.Answer.Hanja != a.Question ||
				a.Inference == nil || a.Inference.Hinted != answers[i].Hinted || len(a.Inference.Meanings) != 12 ||
				(a.Selected != a.Answer && len(a.Inference.SelectedMeanings) != 12) {
				t.Fatal(a)
			}
		}
		vocabulary := map[WordRef]bool{WordRef(saved.Answers[0].Answer): true}
		targets, err := pendingReview(store, user.ID, vocabulary)
		if err != nil || len(targets) != 0 {
			t.Fatal("inference appeared in context review", targets, err)
		}
	})

}
