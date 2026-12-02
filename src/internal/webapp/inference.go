package webapp

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"

	"github.com/elecbug/han-graph/internal/account"
	"github.com/elecbug/han-graph/internal/graph"
)

type inferenceBranch struct {
	Reading graph.Reading `json:"reading"`
	Clues   []graph.Word  `json:"clues"`
}

type inferenceQuestion struct {
	Target   graph.WordSense   `json:"target"`
	Branches []inferenceBranch `json:"branches"`
	Foils    []graph.Word      `json:"foils"`
	From     string            `json:"from,omitempty"`
}

type InferenceCatalog struct {
	Order     []string
	Questions map[string]inferenceQuestion
}

type inferenceRow struct {
	Target string     `json:"target"`
	From   string     `json:"from"`
	Clues  [][]string `json:"clues"`
	Foils  []string   `json:"foils"`
}

func LoadInference(path string, g *graph.Graph) (InferenceCatalog, error) {
	catalog := InferenceCatalog{Order: []string{}, Questions: make(map[string]inferenceQuestion)}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return catalog, nil
	} // Older standalone dictionaries.
	if err != nil {
		return catalog, err
	}
	var rows []inferenceRow
	if err := json.Unmarshal(data, &rows); err != nil {
		return catalog, err
	}
	if len(rows)%2 != 0 {
		return catalog, fmt.Errorf("unpaired inference question in %s", path)
	}
	for i, row := range rows {
		previous := ""
		if i%2 == 1 {
			previous = rows[i-1].Target
		}
		_, duplicate := catalog.Questions[row.Target]
		if duplicate || row.From != previous {
			return catalog, fmt.Errorf("invalid inference pair at %q", row.Target)
		}
		q, err := resolveInference(row, g)
		if err != nil {
			return catalog, fmt.Errorf("inference %s: %w", row.Target, err)
		}
		catalog.Order = append(catalog.Order, row.Target)
		catalog.Questions[row.Target] = q
	}
	return catalog, nil
}

func inferenceWord(g *graph.Graph, hanja string) (graph.WordResult, error) {
	matches := g.FindWords(hanja)
	if len(matches) != 1 || matches[0].Word.Hanja != hanja {
		return graph.WordResult{}, fmt.Errorf("expected one public word for %q", hanja)
	}
	return matches[0], nil
}

func resolveInference(row inferenceRow, g *graph.Graph) (inferenceQuestion, error) {
	var q inferenceQuestion
	target, err := inferenceWord(g, row.Target)
	if err != nil {
		return q, err
	}
	syllables := []rune(target.Word.Word)
	if len(row.Clues) != len(target.Components) || len(syllables) != len(row.Clues) || len(syllables) < 2 || len(row.Foils) != 2 || target.Example == "" {
		return q, errors.New("missing branches, choices or example")
	}
	q.Target, q.From = target.WordSense, row.From
	linked := row.From == ""
	for i, c := range target.Components {
		branch := inferenceBranch{}
		for _, reading := range c.Readings {
			if reading.SoundKo == string(syllables[i]) {
				branch.Reading = reading
				break
			}
		}
		if branch.Reading.ID == "" || len(row.Clues[i]) == 0 {
			return q, fmt.Errorf("missing reading or clue for %s", c.Hanja)
		}
		for _, key := range row.Clues[i] {
			clue, err := inferenceWord(g, key)
			if err != nil {
				return q, err
			}
			if key == row.Target || !slices.Contains(clue.Word.Components, c.Hanja) || len([]rune(clue.Word.Word)) != len([]rune(key)) {
				return q, fmt.Errorf("invalid clue %s for %s", key, c.Hanja)
			}
			branch.Clues = append(branch.Clues, clue.Word)
			linked = linked || key == row.From
		}
		q.Branches = append(q.Branches, branch)
	}
	if !linked || row.Foils[0] == row.Foils[1] || slices.Contains(row.Foils, row.Target) {
		return q, errors.New("invalid transfer link or duplicate choice")
	}
	for _, key := range row.Foils {
		w, err := inferenceWord(g, key)
		if err != nil {
			return q, err
		}
		q.Foils = append(q.Foils, w.Word)
	}
	return q, nil
}

type inferenceSelection struct {
	Target   string `json:"target"`
	Selected string `json:"selected"`
	Hinted   bool   `json:"hinted"`
}

func (q inferenceQuestion) choice(key string) (graph.Word, bool) {
	if key == q.Target.Word.Hanja {
		return q.Target.Word, true
	}
	for _, word := range q.Foils {
		if word.Hanja == key {
			return word, true
		}
	}
	return graph.Word{}, false
}

func choiceMeanings(w graph.Word) map[string]string {
	return map[string]string{
		"ko": w.MeaningKo, "en": w.MeaningEn, "ru": w.MeaningRu, "uz": w.MeaningUz,
		"ky": w.MeaningKy, "zh": w.MeaningZh, "ja": w.MeaningJa, "es": w.MeaningEs,
		"vi": w.MeaningVi, "ne": w.MeaningNe, "mn": w.MeaningMn, "th": w.MeaningTh,
	}
}

func (catalog InferenceCatalog) examRound(id string, answers []inferenceSelection) (account.PracticeRound, error) {
	round := account.PracticeRound{ID: id, Level: account.InferenceLevel}
	if len(answers) != 10 {
		return round, account.ErrInvalid
	}
	seen := make(map[string]bool, len(answers))
	for i, a := range answers {
		q, ok := catalog.Questions[a.Target]
		if !ok || seen[a.Target] {
			return round, account.ErrInvalid
		}
		if i%2 == 0 && q.From != "" || i%2 == 1 && q.From != answers[i-1].Target {
			return round, account.ErrInvalid
		}
		selected, ok := q.choice(a.Selected)
		if !ok {
			return round, account.ErrInvalid
		}
		seen[a.Target] = true
		target := q.Target.Word
		choice := &account.InferenceChoices{Meanings: choiceMeanings(target), Hinted: a.Hinted}
		if target.Hanja != selected.Hanja {
			choice.SelectedMeanings = choiceMeanings(selected)
		}
		round.Answers = append(round.Answers, account.PracticeAnswer{
			Question: a.Target, Selected: account.Ref{Word: selected.Word, Hanja: selected.Hanja},
			Answer: account.Ref{Word: target.Word, Hanja: target.Hanja}, Inference: choice,
		})
	}
	return round, nil
}

func registerInference(mux *http.ServeMux, catalog InferenceCatalog, store *account.Store, resolve func(http.ResponseWriter, *http.Request, bool) (string, bool)) {
	mux.HandleFunc("GET /api/inference", func(w http.ResponseWriter, r *http.Request) {
		key := r.URL.Query().Get("target")
		if key == "" {
			accountJSON(w, 200, catalog.Order)
			return
		}
		q, ok := catalog.Questions[key]
		if !ok {
			http.NotFound(w, r)
			return
		}
		accountJSON(w, 200, q)
	})
	mux.HandleFunc("POST /api/account/inference", func(w http.ResponseWriter, r *http.Request) {
		id, ok := resolve(w, r, true)
		if !ok {
			return
		}
		var body inferenceSelection
		if !accountBody(w, r, &body) {
			return
		}
		q, ok := catalog.Questions[body.Target]
		_, allowed := q.choice(body.Selected)
		if !ok || !allowed {
			accountError(w, account.ErrInvalid)
			return
		}
		result, err := store.WithContext(r.Context()).RecordInference(id, account.InferenceAttempt{Target: body.Target, Selected: body.Selected, Hinted: body.Hinted, Transfer: q.From != ""})
		if err != nil {
			accountError(w, err)
			return
		}
		accountJSON(w, 200, result)
	})
	mux.HandleFunc("POST /api/account/inference/rounds", func(w http.ResponseWriter, r *http.Request) {
		id, ok := resolve(w, r, true)
		if !ok {
			return
		}
		var body struct {
			ID      string               `json:"id"`
			Answers []inferenceSelection `json:"answers"`
		}
		if !accountBody(w, r, &body) {
			return
		}
		round, err := catalog.examRound(body.ID, body.Answers)
		if err == nil {
			err = store.WithContext(r.Context()).SavePractice(id, round)
		}
		if err != nil {
			accountError(w, err)
			return
		}
		accountJSON(w, 200, map[string]bool{"saved": true})
	})
}
