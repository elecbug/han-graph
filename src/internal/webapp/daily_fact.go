package webapp

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
)

type DailyFact struct {
	Word        string            `json:"word"`
	Hanja       string            `json:"hanja"`
	Description map[string]string `json:"description"`
}

// Older and custom dictionaries may omit the daily facts file.
func LoadDailyFacts(path string) ([]DailyFact, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var facts []DailyFact
	if err := json.Unmarshal(data, &facts); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if facts == nil {
		return nil, fmt.Errorf("%s: expected an array of daily facts", path)
	}
	for i, fact := range facts {
		if strings.TrimSpace(fact.Word) == "" || strings.TrimSpace(fact.Hanja) == "" {
			return nil, fmt.Errorf("%s: fact %d needs a word and hanja", path, i+1)
		}
		for _, lang := range []string{"ko", "en", "ru", "uz", "ky", "zh", "ja", "es", "vi", "ne", "mn", "th"} {
			if strings.TrimSpace(fact.Description[lang]) == "" {
				return nil, fmt.Errorf("%s: %s is missing its %s description", path, fact.Word, lang)
			}
		}
	}
	return facts, nil
}
