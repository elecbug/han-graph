package webapp

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestDailyFactsInLoadingPage(t *testing.T) {
	facts, err := LoadDailyFacts(filepath.Join("..", "..", "..", "dataset", "daily-facts.json"))
	if err != nil || len(facts) == 0 {
		t.Fatalf("load bundled facts: count=%d, err=%v", len(facts), err)
	}
	g, practice, _ := testApp(t)
	res := httptest.NewRecorder()
	New(g, practice, Options{DailyFacts: facts}).ServeHTTP(res, httptest.NewRequest("GET", "/", nil))
	early, _, ok := strings.Cut(res.Body.String(), `src="/daily-fact.mjs"`)
	if !ok {
		t.Fatal("missing loading fact module")
	}
	_, data, ok := strings.Cut(early, `<script type="application/json" id="daily-facts">`)
	if !ok {
		t.Fatal("the facts must be available before the loading module runs")
	}
	payload, _, ok := strings.Cut(data, "</script>")
	var loaded []DailyFact
	if !ok || json.Unmarshal([]byte(payload), &loaded) != nil || !reflect.DeepEqual(loaded, facts) {
		t.Fatal("loading page did not receive the dataset in its original order")
	}
}

func TestOptionalDailyFactsFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "daily-facts.json")
	if facts, err := LoadDailyFacts(path); len(facts) != 0 || err != nil {
		t.Fatalf("standalone dictionary without facts: %v, %v", facts, err)
	}
	if err := os.WriteFile(path, []byte(`[{"word":"유리","hanja":"琉璃","description":{"ko":"유리창"}}]`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadDailyFacts(path); err == nil || !strings.Contains(err.Error(), "en description") {
		t.Fatalf("missing translation: %v", err)
	}
}
